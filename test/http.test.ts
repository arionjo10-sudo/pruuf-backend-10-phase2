import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryKv } from '../src/lib/kv.js';
import { makeHarness, type Harness } from './helpers/harness.js';

let h: Harness;
beforeAll(async () => { h = await makeHarness(); });
afterAll(async () => { await h.close(); });

describe('HTTP behaviour', () => {
  it('answers liveness and readiness, and reports not-ready when a dependency is down', async () => {
    expect((await h.call('GET', '/healthz')).body).toEqual({ ok: true });
    expect((await h.call('GET', '/readyz')).status).toBe(200);
    const kv = new MemoryKv();
    kv.ping = async () => false;
    const down = await makeHarness({}, { kv });
    try { expect((await down.call('GET', '/readyz')).status).toBe(503); } finally { await down.close(); }
  });

  it('sends security headers and a request id that also appears in error bodies', async () => {
    const r = await h.call('GET', '/v1/me');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['strict-transport-security']).toBeDefined();
    expect(r.headers['x-request-id']).toBeDefined();
    expect(r.body.error.requestId).toBe(r.headers['x-request-id']);
    expect(r.headers['x-powered-by']).toBeUndefined();
  });

  it('returns JSON for unknown routes, malformed JSON, oversized bodies and bad types', async () => {
    expect((await h.call('GET', '/nope')).body.error.code).toBe('NOT_FOUND');
    const bad = await h.app.inject({ method: 'POST', url: '/v1/auth/otp/request', headers: { 'content-type': 'application/json' }, payload: '{not json' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBeDefined();
    const big = await h.app.inject({ method: 'POST', url: '/v1/auth/otp/request', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ phone: 'x'.repeat(200_000), consent: true }) });
    expect(big.statusCode).toBe(413);
    const typo = await h.call('POST', '/v1/auth/otp/request', { body: { phone: 868, consent: 'yes' } });
    expect(typo.status).toBe(400);
    expect(typo.body.error.code).toBe('VALIDATION');
    expect((await h.call('POST', '/v1/auth/otp/verify', { body: { challengeId: 'not-a-uuid', code: '123456' } })).body.error.code).toBe('VALIDATION');
  });

  it('hides internal errors behind a generic 500 with no stack or message', async () => {
    const u = await h.signIn();
    const real = h.ctx.db.query.bind(h.ctx.db);
    (h.ctx.db as any).query = async (sql: string, p?: unknown[]) => { if (sql.includes('FROM user_sessions')) throw new Error('relation "secret_table" exploded at /srv/app/db.js:42'); return real(sql, p); };
    try {
      const r = await h.call('GET', '/v1/me', { token: u.token });
      expect(r.status).toBe(500);
      expect(r.body.error.code).toBe('INTERNAL');
      expect(JSON.stringify(r.body)).not.toMatch(/secret_table|exploded|\/srv/);
    } finally { (h.ctx.db as any).query = real; }
  });

  it('allows only configured origins', async () => {
    const ok = await h.app.inject({ method: 'GET', url: '/healthz', headers: { origin: 'http://localhost:3000' } });
    expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    const evil = await h.app.inject({ method: 'GET', url: '/healthz', headers: { origin: 'https://evil.example' } });
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('exposes the dev SMS reader only when DEV_ENDPOINTS is on', async () => {
    await h.signIn('868 555 8001');
    const r = await h.call('GET', '/dev/sms?phone=868 555 8001');
    expect(r.body.code).toMatch(/^\d{6}$/);
    const off = await makeHarness({ DEV_ENDPOINTS: 'false' });
    try { expect((await off.call('GET', '/dev/sms?phone=868 555 8001')).status).toBe(404); } finally { await off.close(); }
  });
});

describe('rate limits', () => {
  it('limits requests per IP and says when to retry', async () => {
    const t = await makeHarness({ IP_REQUESTS_PER_MINUTE: '5' });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 7; i++) codes.push((await t.call('GET', '/v1/me')).status);
      expect(codes).toEqual([401, 401, 401, 401, 401, 429, 429]);
      const limited = await t.call('GET', '/v1/me');
      expect(limited.headers['retry-after']).toBeDefined();
      expect(limited.body.error.code).toBe('RATE_LIMITED');
      expect((await t.call('GET', '/healthz')).status).toBe(200); // health checks are never throttled
    } finally { await t.close(); }
  });

  it('limits code requests per IP across different phone numbers', async () => {
    const t = await makeHarness({ IP_SENDS_PER_HOUR: '3' });
    try {
      const out: number[] = [];
      for (let i = 0; i < 5; i++) out.push((await t.call('POST', '/v1/auth/otp/request', { body: { phone: `868 555 810${i}`, consent: true } })).status);
      expect(out).toEqual([200, 200, 200, 429, 429]);
      expect(t.sms.sent).toHaveLength(3);
    } finally { await t.close(); }
  });
});
