import assert from 'node:assert/strict';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { describe, it } from 'node:test';
import { buildFcmMessage, buildServiceJwt, fcmSettingsFromEnv, FcmSettings, LogPushSender } from './push';

const { publicKey, privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const settings: FcmSettings = { projectId: 'akaz-demo', clientEmail: 'push@akaz-demo.iam.gserviceaccount.com', privateKey };
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');

describe('fcmSettingsFromEnv', () => {
  it('is off when nothing is set', () => {
    assert.equal(fcmSettingsFromEnv({}), null);
    assert.equal(fcmSettingsFromEnv({ FCM_SERVICE_ACCOUNT_BASE64: '  ' }), null);
  });
  it('reads a service-account file', () => {
    const read = fcmSettingsFromEnv({ FCM_SERVICE_ACCOUNT_BASE64: encode({ project_id: 'p', client_email: 'e@x', private_key: 'k', extra: 1 }) });
    assert.deepEqual(read, { projectId: 'p', clientEmail: 'e@x', privateKey: 'k' });
  });
  it('explains a value that is not base64 JSON, or is the wrong file', () => {
    assert.throws(() => fcmSettingsFromEnv({ FCM_SERVICE_ACCOUNT_BASE64: 'not json at all' }), /base64-encoded JSON/);
    assert.throws(() => fcmSettingsFromEnv({ FCM_SERVICE_ACCOUNT_BASE64: encode({ project_id: 'p' }) }), /service-account file/);
  });
});

describe('buildServiceJwt', () => {
  it('carries who, what for and when, and is signed with the private key', () => {
    const jwt = buildServiceJwt(settings, 1_800_000_000);
    const [header, claims, signature] = jwt.split('.');
    assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url').toString()), { alg: 'RS256', typ: 'JWT' });
    assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url').toString()), {
      iss: settings.clientEmail,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: 1_800_000_000,
      exp: 1_800_003_600,
    });
    const ok = createVerify('RSA-SHA256').update(`${header}.${claims}`).verify(publicKey, Buffer.from(signature, 'base64url'));
    assert.equal(ok, true);
  });
});

describe('buildFcmMessage', () => {
  it('addresses one phone with a title, a body and string data', () => {
    const { message } = buildFcmMessage('tok', 'AKAZ', 'Your order is ready', { kind: 'ORDER_READY' });
    assert.equal(message.token, 'tok');
    assert.deepEqual(message.notification, { title: 'AKAZ', body: 'Your order is ready' });
    assert.deepEqual(message.data, { kind: 'ORDER_READY' });
  });
});

describe('LogPushSender', () => {
  it('pretends to send in development and refuses in production', async () => {
    const sender = new LogPushSender();
    const was = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'development';
      assert.equal(await sender.send('abcdefghijklmnop', 'T', 'B'), 'SENT');
      process.env.NODE_ENV = 'production';
      await assert.rejects(() => sender.send('abcdefghijklmnop', 'T', 'B'), /No push provider/);
    } finally {
      process.env.NODE_ENV = was;
    }
  });
});
