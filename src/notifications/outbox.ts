import { Queryable } from '../database/database.service';
import { Locale, MessageKind, MessageVars, renderMessage, renderPush } from './templates';

export interface OutboundMessage {
  userId: string;
  phone: string;
  kind: MessageKind;
  vars: MessageVars;
  /** The recipient's language; English if left out. */
  locale?: Locale;
}

export interface OutboundPush {
  userId: string;
  kind: MessageKind;
  vars: MessageVars;
  locale?: Locale;
}

/**
 * Writes messages to the outbox using the caller's transaction, so a message exists only if
 * the booking or invitation that caused it was committed. A worker sends them afterwards.
 * Each person who has the app on a phone also gets the same news as a push notification.
 */
export async function queueMessages(q: Queryable, messages: readonly OutboundMessage[]): Promise<void> {
  if (messages.length === 0) return;
  await q.query(
    /* sql */ `
    INSERT INTO notifications_outbox (user_id, to_phone, kind, body)
    SELECT t.user_id, t.phone, t.kind, t.body
      FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[]) AS t(user_id, phone, kind, body)`,
    [
      messages.map((m) => m.userId),
      messages.map((m) => m.phone),
      messages.map((m) => m.kind),
      messages.map((m) => renderMessage(m.kind, m.vars, m.locale ?? 'en')),
    ],
  );
  await queuePushes(q, messages);
}

/**
 * Queues a push for each person who has at least one registered phone; everyone else is skipped silently.
 * The sender looks up the person's phones when it sends, so a phone added later still gets it.
 */
export async function queuePushes(q: Queryable, pushes: readonly OutboundPush[]): Promise<void> {
  if (pushes.length === 0) return;
  const texts = pushes.map((p) => renderPush(p.kind, p.vars, p.locale ?? 'en'));
  await q.query(
    /* sql */ `
    INSERT INTO notifications_outbox (user_id, channel, to_phone, kind, title, body)
    SELECT t.user_id, 'PUSH', NULL, t.kind, t.title, t.body
      FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[]) AS t(user_id, kind, title, body)
     WHERE EXISTS (SELECT 1 FROM device_tokens d WHERE d.user_id = t.user_id)`,
    [pushes.map((p) => p.userId), pushes.map((p) => p.kind), texts.map((t) => t.title), texts.map((t) => t.body)],
  );
}
