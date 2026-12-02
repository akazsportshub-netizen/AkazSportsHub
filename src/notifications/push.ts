import { createSign } from 'node:crypto';

/** Sends one push notification to one phone. */
export const PUSH_SENDER = Symbol('PUSH_SENDER');

export type PushResult = 'SENT' | 'INVALID_TOKEN';

export interface PushSender {
  /**
   * 'INVALID_TOKEN' means the phone is gone (app removed, token expired) and the token should be forgotten.
   * Anything else that goes wrong (network, provider down) throws, so the message is retried.
   */
  send(token: string, title: string, body: string, data?: Record<string, string>): Promise<PushResult>;
}

/** Writes pushes to the log instead of sending them. Refuses in production so nobody thinks alerts are going out. */
export class LogPushSender implements PushSender {
  async send(token: string, title: string, body: string): Promise<PushResult> {
    if (process.env.NODE_ENV === 'production') throw new Error('No push provider is configured');
    console.log(`[Push] to ${token.slice(0, 12)}…: ${title}: ${body}`);
    return 'SENT';
  }
}

export interface FcmSettings {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

/**
 * Firebase Cloud Messaging settings from FCM_SERVICE_ACCOUNT_BASE64: the service-account JSON file from
 * Firebase, base64-encoded so it fits on one line of .env. Null when unset; throws a readable error when it is set wrongly.
 */
export function fcmSettingsFromEnv(env: Record<string, string | undefined>): FcmSettings | null {
  const raw = env.FCM_SERVICE_ACCOUNT_BASE64?.trim();
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
  } catch {
    throw new Error('FCM_SERVICE_ACCOUNT_BASE64 is not a base64-encoded JSON file');
  }
  const json = parsed as { project_id?: unknown; client_email?: unknown; private_key?: unknown };
  if (typeof json.project_id !== 'string' || typeof json.client_email !== 'string' || typeof json.private_key !== 'string') {
    throw new Error('FCM_SERVICE_ACCOUNT_BASE64 must hold a Firebase service-account file (project_id, client_email, private_key)');
  }
  return { projectId: json.project_id, clientEmail: json.client_email, privateKey: json.private_key };
}

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

const b64url = (value: string | Buffer) => Buffer.from(value).toString('base64url');

/** The signed request Google exchanges for an access token (RS256, valid one hour). */
export function buildServiceJwt(settings: FcmSettings, nowSeconds: number): string {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({ iss: settings.clientEmail, scope: SCOPE, aud: TOKEN_URL, iat: nowSeconds, exp: nowSeconds + 3600 }));
  const signature = createSign('RSA-SHA256').update(`${header}.${claims}`).sign(settings.privateKey);
  return `${header}.${claims}.${b64url(signature)}`;
}

/** The body of an FCM HTTP v1 send. Every `data` value must be a string. */
export function buildFcmMessage(token: string, title: string, body: string, data: Record<string, string> = {}) {
  return {
    message: {
      token,
      notification: { title, body },
      data,
      android: { priority: 'HIGH' },
      apns: { payload: { aps: { sound: 'default' } } },
    },
  };
}

/** Sends through Firebase Cloud Messaging (HTTP v1). Written from Google's public documentation; not yet run against a live project. */
export class FcmPushSender implements PushSender {
  private accessToken: { value: string; expiresAtMs: number } | null = null;

  constructor(private readonly settings: FcmSettings) {}

  private async authToken(): Promise<string> {
    const now = Date.now();
    if (this.accessToken && this.accessToken.expiresAtMs - 60_000 > now) return this.accessToken.value;
    const response = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: buildServiceJwt(this.settings, Math.floor(now / 1000)),
      }),
    });
    const json = (await response.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
    if (!response.ok || !json.access_token) throw new Error(`Google sign-in for push failed (HTTP ${response.status})`);
    this.accessToken = { value: json.access_token, expiresAtMs: now + (json.expires_in ?? 3600) * 1000 };
    return json.access_token;
  }

  async send(token: string, title: string, body: string, data?: Record<string, string>): Promise<PushResult> {
    const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(this.settings.projectId)}/messages:send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await this.authToken()}`, 'content-type': 'application/json' },
      body: JSON.stringify(buildFcmMessage(token, title, body, data)),
    });
    if (response.ok) return 'SENT';
    const text = await response.text().catch(() => '');
    // A phone that no longer exists: Firebase answers 404 / UNREGISTERED, or 400 for a malformed token.
    if (response.status === 404 || /UNREGISTERED|INVALID_ARGUMENT/.test(text)) return 'INVALID_TOKEN';
    if (response.status === 401) this.accessToken = null;
    throw new Error(`Firebase refused the push (HTTP ${response.status})`);
  }
}
