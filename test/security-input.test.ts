import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JPEG, makeHarness, type Harness } from './helpers/harness.js';

let h: Harness;
beforeAll(async () => { h = await makeHarness({ IP_REQUESTS_PER_MINUTE: '100000', ADMIN_LOGIN_IP_PER_15MIN: '100000', ADMIN_LOGIN_PER_EMAIL_15MIN: '100000' }); });
afterAll(async () => { await h.close(); });

const HOSTILE: unknown[] = [
  null, 0, -1, 1e999, true, [], {}, [[]], 'x'.repeat(5000), '',
  "'; DROP TABLE users;--", "' OR '1'='1", '1; SELECT pg_sleep(5)', '${7*7}', '{{7*7}}', '<script>alert(1)</script>', '"><img src=x onerror=alert(1)>',
  '../../../etc/passwd', '%00', 'a\u0000b', '‮\u0000', '𝕳𝖊𝖑𝖑𝖔', '\r\nSet-Cookie: x=1', 'javascript:alert(1)',
  { __proto__: { polluted: true } }, JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}'),
  { a: { b: { c: { d: { e: 'deep' } } } } }, Array.from({ length: 2000 }, (_, i) => i),
];

const PUBLIC: [string, string, Record<string, unknown>][] = [
  ['POST', '/v1/auth/otp/request', { phone: '868 555 0100', consent: true }],
  ['POST', '/v1/auth/otp/verify', { challengeId: 'abc', code: '123456' }],
  ['POST', '/admin/v1/login', { email: 'a@b.co', password: 'whatever12345' }],
  ['POST', '/admin/v1/login/mfa', { challenge: 'x'.repeat(30), code: '123456' }],
  ['POST', '/admin/v1/reset', { email: 'a@b.co', code: 'AAAA-BBBB-CCCC', newPassword: 'another long passphrase' }],
];

const NO_LEAK = /(\bat\s+\S+\s+\(|node_modules|\/home\/|\.ts:\d+|SQLSTATE|syntax error at|pg_catalog|stack)/i;

describe('input validation: public endpoints', () => {
  it('answers every hostile value in every field with a clean 4xx, never a crash and never a stack trace', async () => {
    for (const [m, url, valid] of PUBLIC) {
      for (const field of Object.keys(valid)) {
        for (const bad of HOSTILE) {
          const r = await h.call(m as any, url, { body: { ...valid, [field]: bad } });
          expect(r.status, `${url} ${field}=${JSON.stringify(bad)?.slice(0, 40)}`).toBeLessThan(500);
          expect(JSON.stringify(r.body), `${url} ${field}`).not.toMatch(NO_LEAK);
          expect(r.body.sessionToken ?? r.body.token).toBeUndefined();
        }
      }
    }
    expect(({} as any).polluted).toBeUndefined();
  });

  it('refuses bodies that are not the expected shape', async () => {
    for (const body of ['not json', '[1,2,3]', '"text"', 'null', '{"a":', '{}']) {
      const res = await h.app.inject({ method: 'POST', url: '/v1/auth/otp/request', headers: { 'content-type': 'application/json' }, payload: body });
      expect(res.statusCode, body).toBeGreaterThanOrEqual(400);
      expect(res.statusCode, body).toBeLessThan(500);
      expect(res.body).not.toMatch(NO_LEAK);
    }
    const form = await h.app.inject({ method: 'POST', url: '/v1/auth/otp/request', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'phone=8685550100&consent=true' });
    expect(form.statusCode).toBeGreaterThanOrEqual(400);
    expect(form.statusCode).toBeLessThan(500);
    const xml = await h.app.inject({ method: 'POST', url: '/v1/auth/otp/request', headers: { 'content-type': 'text/xml' }, payload: '<a/>' });
    expect(xml.statusCode).toBeLessThan(500);
  });

  it('stops oversized bodies before they are read', async () => {
    const res = await h.app.inject({ method: 'POST', url: '/admin/v1/login', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(300_000) }) });
    expect(res.statusCode).toBe(413);
  });

  it('rejects phone numbers that are not Trinidad and Tobago numbers', async () => {
    for (const phone of ['', '123', '+44 20 7946 0958', '+1 212 555 0100', '8685550100; DROP', '+1868' + '5'.repeat(40), '٨٦٨٥٥٥٠١٠٠', '868-555-01OO']) {
      const r = await h.call('POST', '/v1/auth/otp/request', { body: { phone, consent: true } });
      expect(r.status, phone).toBeGreaterThanOrEqual(400);
      expect(r.status, phone).toBeLessThan(500);
    }
    expect((await h.call('POST', '/v1/auth/otp/request', { body: { phone: '868 555 0111' } })).status).toBeGreaterThanOrEqual(400); // consent missing
  });
});

describe('input validation: signed-in routes', () => {
  it('rejects malformed ids and query values on staff routes', async () => {
    const a = await h.adminLogin('admin');
    for (const id of ['1', "1' OR 1=1", '../../x', '00000000-0000-0000-0000-00000000000z', '%00', 'x'.repeat(500)]) {
      for (const p of [`/admin/v1/reviews/${encodeURIComponent(id)}`, `/admin/v1/appeals/${encodeURIComponent(id)}`, `/admin/v1/evidence/${encodeURIComponent(id)}`]) {
        const r = await h.call('GET', p, { token: a.token });
        expect([400, 404, 414], p).toContain(r.status);
        expect(JSON.stringify(r.body)).not.toMatch(NO_LEAK);
      }
      expect([400, 404, 414]).toContain((await h.call('POST', `/admin/v1/staff/${encodeURIComponent(id)}/reset-code`, { token: a.token, body: {} })).status);
    }
    for (const q of ["?resolved=' OR 1=1", '?resolved=maybe', '?resolved[]=true', '?resolved=true&resolved=false']) expect((await h.call('GET', `/admin/v1/reviews${q}`, { token: a.token })).status, q).toBeLessThan(500);
    const note = await h.call('POST', '/admin/v1/reviews/00000000-0000-4000-8000-000000000000/resolve', { token: a.token, body: { decision: 'approve; DROP', reasonCode: 'x', note: 'y' } });
    expect(note.status).toBe(400);
  });

  it('rejects malformed citizen requests and never trusts client-supplied identity', async () => {
    const u = await h.signIn();
    await h.bindDevice(u.token);
    for (const bad of HOSTILE) {
      for (const [url] of [['/v1/verification/start'], ['/v1/verification/appeal'], ['/v1/devices/register/verify'], ['/v1/devices/auth/verify']]) {
        const r = await h.call('POST', url!, { token: u.token, body: bad as any });
        expect(r.status, `${url} ${JSON.stringify(bad)?.slice(0, 30)}`).toBeLessThan(500);
        expect(JSON.stringify(r.body)).not.toMatch(NO_LEAK);
      }
    }
    const s = await h.call('POST', '/v1/verification/start', { token: u.token, body: { documentType: 'national_id', userId: 'someone-else', countryCode: 'US', test: { scenario: 'pass' } } });
    expect([200, 400, 403]).toContain(s.status);
    if (s.status === 200) expect(s.body.userId ?? u.userId).toBe(u.userId);
    expect((await h.call('POST', '/v1/verification/start', { token: u.token, body: { documentType: "passport'; --" } })).status).toBe(400);
  });

  it('only accepts real JPEG, PNG and WebP photos, whatever the file is called or claims to be', async () => {
    const u = await h.signIn();
    await h.bindDevice(u.token);
    const s = await h.call('POST', '/v1/verification/start', { token: u.token, body: { documentType: 'passport', test: { scenario: 'pass' } } });
    expect(s.status).toBe(200);
    const url = `/v1/verification/${s.body.idvSessionId}/document/front`;
    const evil: [string, Buffer][] = [
      ['php script', Buffer.from('<?php system($_GET["c"]); ?>')],
      ['svg with script', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>')],
      ['html', Buffer.from('<html><script>alert(1)</script></html>')],
      ['gif', Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'binary')],
      ['pdf', Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj')],
      ['exe', Buffer.from('MZ\x90\x00\x03', 'binary')],
      ['empty', Buffer.alloc(0)],
      ['zeros', Buffer.alloc(64)],
    ];
    for (const [name, bytes] of evil) {
      const r = await h.upload(url, u.token, bytes);
      expect([400, 413], name).toContain(r.status);
      expect(JSON.stringify(r.body)).not.toMatch(NO_LEAK);
    }
    const big = await h.upload(url, u.token, Buffer.concat([JPEG, Buffer.alloc(9 * 1024 * 1024)]));
    expect(big.status).toBe(413);
    expect((await h.upload(`/v1/verification/${s.body.idvSessionId}/document/sideways`, u.token, JPEG)).status).toBeGreaterThanOrEqual(400);
    expect((await h.upload(url, u.token, JPEG)).status).toBe(200);
  });

  it('survives hostile idempotency keys and headers', async () => {
    const a = await h.adminLogin('admin');
    for (const key of ['x'.repeat(5000), "k'; DROP TABLE idempotency;--", '\u0000', 'a b c', '']) {
      const r = await h.call('POST', '/admin/v1/assist', { token: a.token, body: {}, headers: { 'idempotency-key': key } }).catch(() => ({ status: 400 }));
      expect(r.status, key.slice(0, 20)).toBeLessThan(500);
    }
  });
});

describe('response headers', () => {
  it('sets a strict content policy, hides the framework and keeps API answers out of caches', async () => {
    const home = await h.call('GET', '/healthz');
    expect(home.headers['x-powered-by']).toBeUndefined();
    expect(home.headers['x-content-type-options']).toBe('nosniff');
    const csp = String(home.headers['content-security-policy']);
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
    expect(home.headers['referrer-policy']).toBe('no-referrer');
    expect(String(home.headers['permissions-policy'])).toContain('geolocation=()');
    const u = await h.signIn();
    const me = await h.call('GET', '/v1/me', { token: u.token });
    expect(me.headers['cache-control']).toBe('no-store');
    const nf = await h.call('GET', '/does/not/exist');
    expect(nf.status).toBe(404);
    expect(JSON.stringify(nf.body)).not.toMatch(NO_LEAK);
  });

  it('never sets a cookie', async () => {
    const u = await h.signIn();
    for (const r of [await h.call('GET', '/v1/me', { token: u.token }), await h.call('POST', '/admin/v1/login', { body: { email: 'a@b.co', password: 'x'.repeat(14) } }), await h.call('GET', '/healthz')])
      expect(r.headers['set-cookie']).toBeUndefined();
  });

  it('only lets the allowed web origins call the API from a browser', async () => {
    const ok = await h.app.inject({ method: 'OPTIONS', url: '/v1/me', headers: { origin: 'http://localhost:3000', 'access-control-request-method': 'GET' } });
    const bad = await h.app.inject({ method: 'OPTIONS', url: '/v1/me', headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' } });
    expect(ok.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
  });
});
