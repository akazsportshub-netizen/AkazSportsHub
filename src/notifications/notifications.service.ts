import { Inject, Injectable, Logger } from '@nestjs/common';
import { errorMessage } from '../common/api-error';
import { DatabaseService, Queryable } from '../database/database.service';
import { MESSENGER, Messenger } from './messenger';
import { PUSH_SENDER, PushSender } from './push';

const MAX_ATTEMPTS = 5;
const BATCH = 50;

interface DueRow {
  id: string;
  user_id: string;
  to_phone: string | null;
  title: string | null;
  kind: string;
  body: string;
  channel: 'WHATSAPP' | 'SMS' | 'PUSH';
  attempts: number;
  opted_out: boolean;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly db: DatabaseService,
    @Inject(MESSENGER) private readonly messenger: Messenger,
    @Inject(PUSH_SENDER) private readonly pushSender: PushSender,
  ) {}

  /**
   * Sends the messages that are due. Rows are locked while they are sent, so two workers never
   * send the same message. A failure retries after 1, 2, 4 and 8 minutes, then gives up.
   */
  async dispatchDue(): Promise<{ sent: number; failed: number; skipped: number }> {
    const result = { sent: 0, failed: 0, skipped: 0 };
    await this.db.tx(async (q) => {
      const due = await q.query<DueRow>(
        /* sql */ `
        SELECT o.id, o.user_id, o.to_phone, o.title, o.kind, o.body, o.channel, o.attempts, u.notify_opt_out AS opted_out
          FROM notifications_outbox o
          JOIN users u ON u.id = o.user_id
         WHERE o.status = 'PENDING' AND o.send_after <= now()
         ORDER BY o.created_at
         LIMIT ${BATCH}
           FOR UPDATE OF o SKIP LOCKED`,
      );
      for (const row of due) {
        if (row.opted_out) {
          await q.query(/* sql */ `UPDATE notifications_outbox SET status = 'SKIPPED' WHERE id = $1`, [row.id]);
          result.skipped += 1;
          continue;
        }
        try {
          const providerMessageId = row.channel === 'PUSH' ? await this.sendPush(q, row) : (await this.messenger.send(row.to_phone as string, row.body, row.channel)).providerMessageId;
          if (providerMessageId === 'NO_DEVICES') {
            await q.query(/* sql */ `UPDATE notifications_outbox SET status = 'SKIPPED' WHERE id = $1`, [row.id]);
            result.skipped += 1;
            continue;
          }
          await q.query(
            /* sql */ `
            UPDATE notifications_outbox
               SET status = 'SENT', sent_at = now(), attempts = attempts + 1, provider_message_id = $2, last_error = NULL
             WHERE id = $1`,
            [row.id, providerMessageId],
          );
          result.sent += 1;
        } catch (error) {
          const attempts = row.attempts + 1;
          await q.query(
            /* sql */ `
            UPDATE notifications_outbox
               SET attempts = $2, last_error = $3,
                   status = CASE WHEN $2 >= ${MAX_ATTEMPTS} THEN 'FAILED' ELSE 'PENDING' END,
                   send_after = now() + make_interval(mins => power(2, $2 - 1)::int)
             WHERE id = $1`,
            [row.id, attempts, errorMessage(error).slice(0, 500)],
          );
          result.failed += 1;
          this.logger.warn(`Message ${row.id} failed (attempt ${attempts}): ${errorMessage(error)}`);
        }
      }
    });
    return result;
  }

  /**
   * Sends one push to every phone the person has. A phone Firebase no longer knows is forgotten.
   * Succeeds when at least one phone took it; throws (so the message is retried) when every phone failed.
   */
  private async sendPush(q: Queryable, row: DueRow): Promise<string> {
    const devices = await q.query<{ id: string; token: string }>(/* sql */ `SELECT id, token FROM device_tokens WHERE user_id = $1`, [row.user_id]);
    if (devices.length === 0) return 'NO_DEVICES';
    let delivered = 0;
    let lastError: unknown = null;
    for (const device of devices) {
      try {
        const outcome = await this.pushSender.send(device.token, row.title ?? 'AKAZ', row.body, { kind: row.kind });
        if (outcome === 'SENT') delivered += 1;
        else await q.query(/* sql */ `DELETE FROM device_tokens WHERE id = $1`, [device.id]);
      } catch (error) {
        lastError = error;
      }
    }
    if (delivered === 0 && lastError) throw lastError;
    return `push:${delivered}`;
  }
}
