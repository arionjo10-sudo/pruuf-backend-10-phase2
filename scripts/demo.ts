/**
 * Drives the whole Phase 1 journey against a RUNNING server, the way the mobile app would:
 * phone code -> passkey -> document photos -> selfie -> decision.
 *
 *   npm run demo -- http://localhost:8080 pass
 *   npm run demo -- http://localhost:8080 face_mismatch
 *
 * Needs the server in development mode (mock ID provider, DEV_ENDPOINTS=true) and http://localhost:3000 in
 * ALLOWED_ORIGINS. The "phone" is read from the dev SMS endpoint. The passkey is a software authenticator.
 * Scenarios: pass | expired | face_mismatch | face_reject | liveness_fail | unreadable | unsupported | duplicate
 */
import { SoftAuthenticator } from '../test/helpers/authenticator.js';

const base = (process.argv[2] ?? 'http://localhost:8080').replace(/\/$/, '');
const scenario = process.argv[3] ?? 'pass';
const phone = `868 555 ${String(Math.floor(1000 + Math.random() * 8999))}`;
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]);

const say = (s: string) => console.log(`\n▸ ${s}`);
async function api(method: string, path: string, o: { token?: string; json?: unknown; form?: FormData } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(o.json ? { 'content-type': 'application/json' } : {}) },
    body: o.json ? JSON.stringify(o.json) : o.form,
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${JSON.stringify(body.error ?? body)}`);
  return body;
}
const photo = (name: string) => {
  const f = new FormData();
  f.set('file', new Blob([new Uint8Array(JPEG)], { type: 'image/jpeg' }), name);
  return f;
};

say(`Asking for a code for ${phone}`);
const req = await api('POST', '/v1/auth/otp/request', { json: { phone, consent: true } });
console.log(`  code sent to ${req.maskedPhone}, expires in ${req.expiresInSec}s`);
const sms = await api('GET', `/dev/sms?phone=${encodeURIComponent(phone)}`);
console.log(`  (dev inbox) "${sms.body.split('\n')[0]}"`);

say('Entering the code');
const v = await api('POST', '/v1/auth/otp/verify', { json: { challengeId: req.challengeId, code: sms.code } });
console.log(`  signed in as ${v.userId} (new account: ${v.created})`);

say('Binding this device with a passkey');
const auth = new SoftAuthenticator();
const ro = await api('POST', '/v1/devices/register/options', { token: v.sessionToken });
const dev = await api('POST', '/v1/devices/register/verify', { token: v.sessionToken, json: { response: auth.register(ro.challenge) } });
console.log(`  device bound, strength: ${dev.bindingStrength}`);

say(`Starting ID verification (scenario: ${scenario})`);
const s = await api('POST', '/v1/verification/start', { token: v.sessionToken, json: { documentType: 'national_id', test: { scenario } } });
await api('POST', `/v1/verification/${s.idvSessionId}/document/front`, { token: v.sessionToken, form: photo('front.jpg') });
await api('POST', `/v1/verification/${s.idvSessionId}/document/back`, { token: v.sessionToken, form: photo('back.jpg') });
console.log('  front and back uploaded');
const live = await api('POST', `/v1/verification/${s.idvSessionId}/liveness`, { token: v.sessionToken, form: photo('selfie.jpg') });

if (live.pending) {
  say('Provider is still working. Delivering its signed webhook (dev helper)...');
  await api('POST', '/dev/idv/deliver');
}
const final = await api('GET', '/v1/verification/status', { token: v.sessionToken });

say('Result the citizen sees');
console.log(JSON.stringify(final, null, 2));

const key = process.env.SERVICE_KEY;
if (key) {
  say('What a downstream service sees (internal API, no personal data)');
  const r = await fetch(`${base}/internal/v1/users/${v.userId}/assurance`, { headers: { authorization: `Bearer ${key}` } });
  console.log(JSON.stringify(await r.json(), null, 2));
} else {
  console.log('\n(set SERVICE_KEY=<one of SERVICE_API_KEYS> to also print the internal-API view)');
}
