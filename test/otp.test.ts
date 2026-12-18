import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeHarness, type Harness } from './helpers/harness.js';
import { normalizeTT } from '../src/lib/phone.js';

let h: Harness;
beforeAll(async () => { h = await makeHarness(); });
afterAll(async () => { await h.close(); });

const req = (phone: string, consent = true) => h.call('POST', '/v1/auth/otp/request', { body: { phone, consent } });
const e = (p: string) => normalizeTT(p)!;

describe('phone normalisation', () => {
  it.each(['868 555 0142', '(868) 555-0142', '1 868 555 0142', '+18685550142', '8685550142'])('accepts %s', (p) => expect(normalizeTT(p)).toBe('+18685550142'));
  it.each(['555 0142', '+442071234567', '868 155 0142', 'abcdefghij', '+1868555014', ''])('rejects %s', (p) => expect(normalizeTT(p)).toBeNull());
});

describe('OTP', () => {
  it('rejects bad numbers and missing consent without sending anything', async () => {
    const before = h.sms.sent.length;
    expect((await req('12345')).body.error.code).toBe('INVALID_PHONE');
    expect((await req('868 555 3001', false)).body.error.code).toBe('CONSENT_REQUIRED');
    expect(h.sms.sent.length).toBe(before);
  });

  it('sends a 6-digit code in WebOTP format and never stores it in the clear', async () => {
    const r = await req('868 555 3002');
    expect(r.status).toBe(200);
    expect(r.body.maskedPhone).toBe('+1868***3002');
    const m = h.sms.last(e('868 555 3002'))!;
    expect(m.body).toMatch(/^\d{6} is your PRUUF verification code/);
    expect(m.body).toMatch(/@localhost #\d{6}$/);
    const code = h.sms.codeFor(e('868 555 3002'))!;
    const stored = await h.ctx.kv.get(`otp:code:${[...(h.ctx.kv as any).m.keys()].find((k: string) => k.startsWith('otp:code:'))!.slice(9)}`);
    expect(stored).not.toContain(code);
  });

  it('allows a wrong code only three times, then locks the number', async () => {
    const r = await req('868 555 3003');
    const bad = (c: string) => h.call('POST', '/v1/auth/otp/verify', { body: { challengeId: r.body.challengeId, code: c } });
    const real = h.sms.codeFor(e('868 555 3003'))!;
    const wrong = real === '000000' ? '111111' : '000000';
    const a1 = await bad(wrong);
    expect(a1.body.error).toMatchObject({ code: 'OTP_INVALID', attemptsLeft: 2 });
    await bad(wrong);
    await bad(wrong);
    const a4 = await bad(real); // even the right code is refused after the limit
    expect(a4.status).toBe(429);
    expect(a4.body.error.code).toBe('OTP_LOCKED');
    expect(a4.headers['retry-after']).toBeDefined();
    const again = await req('868 555 3003');
    expect(again.status).toBe(429);
  });

  it('makes a code single-use', async () => {
    const r = await req('868 555 3004');
    const code = h.sms.codeFor(e('868 555 3004'))!;
    const ok = await h.call('POST', '/v1/auth/otp/verify', { body: { challengeId: r.body.challengeId, code } });
    expect(ok.status).toBe(200);
    const replay = await h.call('POST', '/v1/auth/otp/verify', { body: { challengeId: r.body.challengeId, code } });
    expect(replay.body.error.code).toBe('OTP_EXPIRED');
  });

  it('expires after the lifetime', async () => {
    const r = await req('868 555 3005');
    const code = h.sms.codeFor(e('868 555 3005'))!;
    const kv = h.ctx.kv as any;
    for (const [k, v] of kv.m) v.exp = Date.now() - 1; // age everything past its TTL
    const res = await h.call('POST', '/v1/auth/otp/verify', { body: { challengeId: r.body.challengeId, code } });
    expect(res.body.error.code).toBe('OTP_EXPIRED');
  });

  it('refuses a second code inside the resend window', async () => {
    expect((await req('868 555 3006')).status).toBe(200);
    const second = await req('868 555 3006');
    expect(second.status).toBe(429);
    expect(second.body.error.code).toBe('OTP_RESEND_TOO_SOON');
  });

  it('caps codes per number per hour', async () => {
    const p = '868 555 3007';
    const hash = h.ctx.keys.hmac('phone', e(p));
    let blocked: any;
    for (let i = 0; i < 7 && !blocked; i++) {
      await h.ctx.kv.del(`otp:resend:${hash}`);
      const r = await req(p);
      if (r.status === 429) blocked = r;
    }
    expect(blocked.body.error.code).toBe('OTP_SEND_LIMIT');
  });

  it('answers the same for a new number and an existing account (no account enumeration)', async () => {
    const existing = await h.signIn('868 555 3008');
    expect(existing.userId).toBeDefined();
    await h.ctx.kv.del(`otp:resend:${h.ctx.keys.hmac('phone', e('868 555 3008'))}`);
    const a = await req('868 555 3008');
    const b = await req('868 555 3009');
    expect(Object.keys(a.body).sort()).toEqual(Object.keys(b.body).sort());
    expect(a.status).toBe(b.status);
  });

  it('gives the same user the same opaque ID on every sign-in, and stores no plaintext phone', async () => {
    const a = await h.signIn('868 555 3010');
    const b = await h.signIn('868 555 3010');
    expect(b.userId).toBe(a.userId);
    expect(b.token).not.toBe(a.token);
    const row = (await h.ctx.db.query<any>('SELECT * FROM users WHERE id = $1', [a.userId])).rows[0];
    expect(JSON.stringify(row)).not.toContain('5553010');
    expect(row.phone_last4).toBe('3010');
    expect(await (await import('../src/services/phone.js')).decryptPhone(h.ctx, a.userId)).toBe('+18685553010');
  });

  it('records consent with the notice version', async () => {
    await req('868 555 3011');
    const c = (await h.ctx.db.query<any>('SELECT notice_version FROM consents WHERE phone_hash = $1', [h.ctx.keys.hmac('phone', e('868 555 3011'))])).rows;
    expect(c[0].notice_version).toMatch(/^privacy-notice-/);
  });

  it('rejects a wrong-format code before touching the challenge', async () => {
    const r = await req('868 555 3012');
    const res = await h.call('POST', '/v1/auth/otp/verify', { body: { challengeId: r.body.challengeId, code: '12ab56' } });
    expect(res.status).toBe(400);
  });
});

describe('sessions', () => {
  it('rejects missing, malformed and revoked tokens', async () => {
    expect((await h.call('GET', '/v1/me')).status).toBe(401);
    expect((await h.call('GET', '/v1/me', { token: 'short' })).status).toBe(401);
    const s = await h.signIn('868 555 3013');
    expect((await h.call('GET', '/v1/me', { token: s.token })).status).toBe(200);
    await h.call('POST', '/v1/auth/logout', { token: s.token });
    expect((await h.call('GET', '/v1/me', { token: s.token })).status).toBe(401);
  });

  it('expires sessions', async () => {
    const s = await h.signIn('868 555 3014');
    h.clock.advance(3 * 3600 * 1000);
    expect((await h.call('GET', '/v1/me', { token: s.token })).status).toBe(401);
    h.clock.advance(-3 * 3600 * 1000);
  });

  it('stores only a hash of the session token', async () => {
    const s = await h.signIn('868 555 3015');
    const rows = (await h.ctx.db.query<any>('SELECT token_hash FROM user_sessions WHERE user_id = $1', [s.userId])).rows;
    expect(rows.some((r) => r.token_hash === s.token)).toBe(false);
  });
});
