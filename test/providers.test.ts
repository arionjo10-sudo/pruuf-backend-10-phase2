import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { HttpSmsGateway } from '../src/providers/sms.js';
import { TwilioVerifyVerifier } from '../src/providers/phone.js';
import { IdswyftProvider, toIsoDate } from '../src/providers/idv/idswyft.js';
import { ProviderError, WebhookSignatureError } from '../src/providers/idv/types.js';
import { decide, runChecks } from '../src/domain/policy.js';
import { JPEG, makeHarness } from './helpers/harness.js';

type Call = { url: string; method: string; headers: Record<string, string>; body: any };
function mockFetch(handler: (c: Call) => { status?: number; json?: unknown; headers?: Record<string, string> }) {
  const calls: Call[] = [];
  const f = (async (url: any, init: any = {}) => {
    const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
    const call: Call = { url: String(url), method: init.method ?? 'GET', headers, body: init.body };
    calls.push(call);
    const r = handler(call);
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200, headers: { 'content-type': 'application/json', ...(r.headers ?? {}) } });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('HttpSmsGateway', () => {
  it('posts the message with a bearer token and returns the provider id', async () => {
    const m = mockFetch(() => ({ json: { id: 'msg-1' } }));
    const r = await new HttpSmsGateway('https://sms.example/send', 'tok', m.f).send('+18685550142', 'hello');
    expect(r.id).toBe('msg-1');
    expect(m.calls[0]).toMatchObject({ url: 'https://sms.example/send', method: 'POST' });
    expect(m.calls[0]!.headers.authorization).toBe('Bearer tok');
    expect(JSON.parse(m.calls[0]!.body)).toEqual({ to: '+18685550142', body: 'hello' });
  });
  it('throws when the gateway refuses', async () => {
    await expect(new HttpSmsGateway('https://sms.example/send', undefined, mockFetch(() => ({ status: 502 })).f).send('+18685550142', 'x')).rejects.toThrow(/502/);
  });
});

describe('TwilioVerifyVerifier', () => {
  const cfg = { accountSid: 'AC123', authToken: 'secret', serviceSid: 'VA456' };
  it('starts a verification over SMS with Basic auth and never sends the code itself', async () => {
    const m = mockFetch(() => ({ status: 201, json: { sid: 'VE789', status: 'pending' } }));
    const r = await new TwilioVerifyVerifier(cfg, m.f).start('+18685550142');
    expect(r.ref).toBe('VE789');
    expect(m.calls[0]!.url).toBe('https://verify.twilio.com/v2/Services/VA456/Verifications');
    expect(m.calls[0]!.headers.authorization).toBe(`Basic ${Buffer.from('AC123:secret').toString('base64')}`);
    expect(String(m.calls[0]!.body)).toBe('To=%2B18685550142&Channel=sms');
  });
  it('maps approved, pending and expired checks correctly and throws on provider errors', async () => {
    const v = (status: number, json: object) => new TwilioVerifyVerifier(cfg, mockFetch(() => ({ status, json })).f);
    expect(await v(200, { status: 'approved' }).check('x', '+18685550142', '123456')).toBe(true);
    expect(await v(200, { status: 'pending' }).check('x', '+18685550142', '123456')).toBe(false);
    expect(await v(404, {}).check('x', '+18685550142', '123456')).toBe(false);
    await expect(v(500, {}).check('x', '+18685550142', '123456')).rejects.toThrow(/500/);
    await expect(v(429, {}).start('+18685550142')).rejects.toThrow(/429/);
  });
  it('drives the real OTP service end to end with Twilio selected', async () => {
    const m = mockFetch((c) => (c.url.endsWith('/Verifications') ? { status: 201, json: { sid: 'VE1' } } : { json: { status: new URLSearchParams(String(c.body)).get('Code') === '424242' ? 'approved' : 'pending' } }));
    const h = await makeHarness({}, { phone: new TwilioVerifyVerifier(cfg, m.f) });
    try {
      const r = await h.call('POST', '/v1/auth/otp/request', { body: { phone: '868 555 7001', consent: true } });
      expect(r.status).toBe(200);
      expect(h.sms.sent).toHaveLength(0); // Twilio sends it, not us
      expect((await h.call('POST', '/v1/auth/otp/verify', { body: { challengeId: r.body.challengeId, code: '111111' } })).body.error.code).toBe('OTP_INVALID');
      const ok = await h.call('POST', '/v1/auth/otp/verify', { body: { challengeId: r.body.challengeId, code: '424242' } });
      expect(ok.status).toBe(200);
      expect(ok.body.userId).toMatch(/^PRF-/);
    } finally { await h.close(); }
  });
});

describe('toIsoDate', () => {
  it.each([['2031-08-21', '2031-08-21'], ['2031-08-21T00:00:00Z', '2031-08-21'], ['21.08.2031', '2031-08-21'], ['21/08/2031', '2031-08-21'], ['1/2/2031', '2031-02-01'], ['31.02.2031', null], ['yesterday', null], ['', null]])('%s -> %s', (i, o) => expect(toIsoDate(i)).toBe(o));
  it('treats day-first as the local convention, never month-first', () => expect(toIsoDate('03/04/2030')).toBe('2030-04-03'));
});

const SECRET = 'whsec-test';
const fullStatus = (over: object = {}) => ({
  verification_id: 'v-1', status: 'COMPLETE', final_result: 'verified', detected_document_type: 'drivers_license',
  ocr_data: { first_name: 'Ann', last_name: 'Lee', date_of_birth: '15.06.1990', document_number: 'TT123', expiry_date: '2031-01-01', country_code: 'TT' },
  cross_validation_results: { verdict: 'PASS', score: 0.97, failures: [] },
  liveness_results: { liveness_passed: true, liveness_score: 0.9, liveness_mode: 'active' },
  face_match_results: { passed: true, similarity_score: 0.93, threshold_used: 0.8 }, ...over,
});

describe('IdswyftProvider', () => {
  const make = (handler: Parameters<typeof mockFetch>[0], extra: object = {}) => {
    const m = mockFetch(handler);
    return { m, p: new IdswyftProvider({ baseUrl: 'https://idv.internal', apiKey: 'key-1', webhookSecret: SECRET, fetch: m.f, ...extra }) };
  };

  it('initialises a session with our random id as user_id, the API key and an idempotency key', async () => {
    const { m, p } = make(() => ({ status: 201, json: { verification_id: 'v-1' } }), { sandbox: true });
    expect(await p.createSession({ sessionRef: 'sess-abc', documentType: 'national_id', countryCode: 'TT' })).toEqual({ providerRef: 'v-1' });
    expect(m.calls[0]).toMatchObject({ url: 'https://idv.internal/api/v2/verify/initialize', method: 'POST' });
    expect(m.calls[0]!.headers['x-api-key']).toBe('key-1');
    expect(m.calls[0]!.headers['idempotency-key']).toBe('init-sess-abc');
    expect(JSON.parse(m.calls[0]!.body)).toEqual({ user_id: 'sess-abc', sandbox: true, verification_mode: 'full' });
  });

  it('uploads front, back and selfie to the documented routes with the right fields', async () => {
    const { m, p } = make(() => ({ json: {} }));
    const file = { bytes: JPEG, mime: 'image/jpeg', filename: 'a.jpg' };
    await p.submitDocument({ providerRef: 'v-1', side: 'front', documentType: 'permit', countryCode: 'TT', file });
    await p.submitDocument({ providerRef: 'v-1', side: 'back', documentType: 'permit', countryCode: 'TT', file });
    await p.submitLiveness({ providerRef: 'v-1', file, metadata: { frames: 3 } });
    expect(m.calls.map((c) => c.url)).toEqual(['https://idv.internal/api/v2/verify/v-1/front-document', 'https://idv.internal/api/v2/verify/v-1/back-document', 'https://idv.internal/api/v2/verify/v-1/live-capture']);
    const [front, back, live] = m.calls.map((c) => c.body as FormData);
    expect(front!.get('document_type')).toBe('drivers_license'); // our "permit" maps to their name
    expect(front!.get('country_code')).toBe('TT');
    expect(front!.get('document')).toBeInstanceOf(Blob);
    expect(back!.get('country_code')).toBeNull();
    expect(live!.get('selfie')).toBeInstanceOf(Blob);
    expect(live!.get('liveness_metadata')).toBe('{"frames":3}');
    expect(m.calls.every((c) => c.headers['x-api-key'] === 'key-1')).toBe(true);
  });

  it('normalises a complete result into our vocabulary', async () => {
    const { p } = make(() => ({ json: fullStatus() }));
    const r = (await p.getResult('v-1')) as any;
    expect(r.document).toMatchObject({ detectedType: 'permit', country: 'TT', firstName: 'Ann', dateOfBirth: '1990-06-15', documentNumber: 'TT123', expiryDate: '2031-01-01' });
    expect(r.document.crossValidation).toEqual({ verdict: 'PASS', score: 0.97, failures: [] });
    expect(r.liveness).toEqual({ passed: true, score: 0.9, mode: 'active' });
    expect(r.face).toEqual({ passed: true, score: 0.93, thresholdUsed: 0.8 });
    expect(r.providerFinal).toBe('verified');
    const c = { phoneVerified: true, deviceBindingStrength: 'device_bound' as const, requireSingleDeviceBinding: false, allowedCountries: ['TT'], supportedDocTypes: ['permit'], faceMatchThreshold: 0.8, faceRejectBelow: 0.4, now: new Date('2026-12-09'), duplicateDocument: false, declaredDocType: 'permit' };
    expect(decide(runChecks(r, c), c).status).toBe('VERIFIED');
  });

  it.each(['PENDING', 'PROCESSING', 'AWAITING_BACK', '', 'something_new'])('treats status "%s" as not finished', async (status) => {
    const { p } = make(() => ({ json: { status } }));
    expect(await p.getResult('v-1')).toEqual({ pending: true });
  });

  it('maps a hard rejection for liveness to a failed liveness check', async () => {
    const { p } = make(() => ({ json: { status: 'HARD_REJECTED', failure_reason: 'LIVENESS_FAILED' } }));
    const r = (await p.getResult('v-1')) as any;
    expect(r.liveness.passed).toBe(false);
  });

  it('fails closed when the result shape is not what we expected: never a pass', async () => {
    const { p } = make(() => ({ json: { status: 'COMPLETE', final_result: 'verified' } })); // provider claims success, gives no evidence
    const r = (await p.getResult('v-1')) as any;
    expect(r.document.documentNumber).toBeNull();
    expect(r.face.score).toBeNull();
    const c = { phoneVerified: true, deviceBindingStrength: 'device_bound' as const, requireSingleDeviceBinding: false, allowedCountries: ['TT'], supportedDocTypes: ['national_id'], faceMatchThreshold: 0.8, faceRejectBelow: 0.4, now: new Date('2026-12-09'), duplicateDocument: false, declaredDocType: 'national_id' };
    expect(decide(runChecks(r, c), c).status).not.toBe('VERIFIED');
  });

  it('turns provider errors into ProviderError without leaking the key', async () => {
    const { p } = make(() => ({ status: 401, json: { error: { code: 'INVALID_KEY' } } }));
    const e = await p.createSession({ sessionRef: 's', documentType: 'national_id', countryCode: 'TT' }).catch((x) => x);
    expect(e).toBeInstanceOf(ProviderError);
    expect(e.status).toBe(401);
    expect(e.message).not.toContain('key-1');
    await expect(make(() => ({ json: {} })).p.createSession({ sessionRef: 's', documentType: 'national_id', countryCode: 'TT' })).rejects.toThrow(/no verification_id/);
  });

  describe('webhook verification', () => {
    const { p } = make(() => ({ json: {} }));
    const body = Buffer.from(JSON.stringify({ event_id: 'e-1', verification_id: 'v-1' }));
    const mac = createHmac('sha256', SECRET).update(body).digest();
    it('accepts a hex signature, a base64 signature and a sha256= prefix', () => {
      for (const sig of [mac.toString('hex'), mac.toString('base64'), `sha256=${mac.toString('hex')}`, mac.toString('hex').toUpperCase()])
        expect(p.verifyWebhook(body, { 'x-idswyft-signature': sig })).toEqual({ eventId: 'e-1', providerRef: 'v-1' });
    });
    it('rejects missing, wrong, truncated and other-key signatures and altered bodies', () => {
      const bad = (headers: any, b = body) => expect(() => p.verifyWebhook(b, headers)).toThrow(WebhookSignatureError);
      bad({});
      bad({ 'x-idswyft-signature': 'abc' });
      bad({ 'x-idswyft-signature': mac.toString('hex').slice(0, 40) });
      bad({ 'x-idswyft-signature': createHmac('sha256', 'other').update(body).digest('hex') });
      bad({ 'x-idswyft-signature': mac.toString('hex') }, Buffer.from(body.toString().replace('v-1', 'v-2')));
    });
    it('rejects a correctly signed body that names no verification, and falls back to a body hash for the event id', () => {
      const nb = Buffer.from('{"hello":1}');
      expect(() => p.verifyWebhook(nb, { 'x-idswyft-signature': createHmac('sha256', SECRET).update(nb).digest('hex') })).toThrow(/no verification/);
      const noId = Buffer.from('{"verification_id":"v-9"}');
      const r = p.verifyWebhook(noId, { 'x-idswyft-signature': createHmac('sha256', SECRET).update(noId).digest('hex') });
      expect(r.eventId).toMatch(/^[0-9a-f]{64}$/);
    });
  });
});

describe('whole system with the real Idswyft adapter (fake server)', () => {
  let h: Awaited<ReturnType<typeof makeHarness>>;
  let status: object;
  const seen: string[] = [];
  beforeAll(async () => {
    const m = mockFetch((c) => {
      seen.push(`${c.method} ${new URL(c.url).pathname}`);
      if (c.url.endsWith('/initialize')) return { status: 201, json: { verification_id: 'idsw-1' } };
      if (c.url.endsWith('/status')) return { json: status };
      return { json: {} };
    });
    const idv = new IdswyftProvider({ baseUrl: 'https://idv.internal', apiKey: 'k', webhookSecret: SECRET, fetch: m.f });
    h = await makeHarness({}, { idv });
  });
  afterAll(async () => { await h.close(); });

  it('verifies a person from provider data, using only documented routes', async () => {
    status = fullStatus({ detected_document_type: 'national_id', verification_id: 'idsw-1' });
    const u = await h.signIn();
    await h.bindDevice(u.token);
    const r = await h.runVerification(u.token, {});
    expect(r.final.status.state).toBe('VERIFIED');
    expect(seen).toEqual(['POST /api/v2/verify/initialize', 'POST /api/v2/verify/idsw-1/front-document', 'POST /api/v2/verify/idsw-1/back-document', 'POST /api/v2/verify/idsw-1/live-capture', 'GET /api/v2/verify/idsw-1/status']);
  });

  it('accepts its signed webhook through the real route', async () => {
    const raw = JSON.stringify({ event_id: 'ev-77', verification_id: 'idsw-1' });
    const sig = createHmac('sha256', SECRET).update(raw).digest('hex');
    const res = await h.app.inject({ method: 'POST', url: '/v1/webhooks/idv', headers: { 'content-type': 'application/json', 'x-idswyft-signature': sig }, payload: raw });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ processed: true });
    const bad = await h.app.inject({ method: 'POST', url: '/v1/webhooks/idv', headers: { 'content-type': 'application/json', 'x-idswyft-signature': 'nope' }, payload: raw });
    expect(bad.statusCode).toBe(403);
  });
});
