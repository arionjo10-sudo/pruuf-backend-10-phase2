import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedDevStaff, DEV_STAFF, DEV_STAFF_PASSWORD } from '../src/devseed.js';
import { makeHarness, type Harness } from './helpers/harness.js';

describe('bundled web client', () => {
  let on: Harness;
  let off: Harness;
  beforeAll(async () => {
    on = await makeHarness({ SERVE_WEB: 'true', DEV_SEED_ADMINS: 'true' });
    off = await makeHarness();
  });
  afterAll(async () => { await on.close(); await off.close(); });

  it('serves the citizen app, the staff console and their assets when enabled', async () => {
    for (const [url, type, marker] of [
      ['/', 'text/html', 'PRUUF Verify'],
      ['/admin', 'text/html', 'Staff console'],
      ['/assets/app.css', 'text/css', '--brand'],
      ['/assets/api.js', 'text/javascript', 'createPasskey'],
      ['/assets/citizen.js', 'text/javascript', 'route'],
      ['/assets/admin.js', 'text/javascript', 'failureView'],
      ['/assets/admin.css', 'text/css', '--crit'],
      ['/assets/samples.js', 'text/javascript', 'SPECIMEN'],
      ['/assets/format.js', 'text/javascript', 'fmtPhone'],
      ['/assets/side.js', 'text/javascript', 'Verification pipeline'],
      ['/assets/notice.js', 'text/javascript', 'NOTICE_VERSION'],
      ['/assets/rules.js', 'text/javascript', 'RULES_VERSION'],
      ['/assets/lowband.js', 'text/javascript', 'preparePhoto'],
      ['/assets/bank.js', 'text/javascript', 'Coralwind'],
      ['/assets/bank.css', 'text/css', '--gold'],
    ] as const) {
      const r = await on.app.inject({ method: 'GET', url: url });
      expect(r.statusCode, url).toBe(200);
      expect(r.headers['content-type'], url).toContain(type);
      expect(r.body, url).toContain(marker);
    }
  });

  it('serves nothing else: unknown names and traversal attempts are plain 404s', async () => {
    for (const url of ['/assets/../package.json', '/assets/%2e%2e/package.json', '/assets/secret.txt', '/web/index.html', '/index.html']) {
      expect((await on.app.inject({ method: 'GET', url })).statusCode, url).toBe(404);
    }
  });

  it('serves no pages unless asked to', async () => {
    expect((await off.call('GET', '/')).status).toBe(404);
    expect((await off.call('GET', '/admin')).status).toBe(404);
  });

  it('uses no inline scripts or external script hosts, so a strict CSP can be added later', () => {
    for (const f of ['index.html', 'admin.html', 'bank.html']) {
      const html = readFileSync(new URL(`../web/${f}`, import.meta.url), 'utf8');
      expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
      expect(html).not.toMatch(/<script[^>]*src="https?:/);
    }
  });
});

describe('development helpers', () => {
  it('lists demo staff only when seeding is on, and they can really sign in', async () => {
    const h = await makeHarness({ DEV_SEED_ADMINS: 'true' });
    try {
      await seedDevStaff(h.ctx);
      await seedDevStaff(h.ctx); // idempotent
      const info = (await h.call('GET', '/dev/info')).body;
      expect(info.demoStaff.map((s: any) => s.role).sort()).toEqual(['admin', 'reviewer']);
      for (const s of DEV_STAFF) {
        const r = await h.call('POST', '/admin/v1/login', { body: { email: s.email, password: DEV_STAFF_PASSWORD } });
        expect(r.status, s.email).toBe(200);
        expect(r.body.admin.role).toBe(s.role);
      }
    } finally { await h.close(); }
  });

  it('does not reveal demo credentials when seeding is off', async () => {
    const h = await makeHarness();
    try { expect((await h.call('GET', '/dev/info')).body.demoStaff).toEqual([]); } finally { await h.close(); }
  });

  it('refuses to seed demo staff in production', async () => {
    const h = await makeHarness();
    try {
      (h.ctx.cfg as any).NODE_ENV = 'production';
      await expect(seedDevStaff(h.ctx)).rejects.toThrow(/production/);
    } finally { await h.close(); }
  });
});

describe('Coralwind demo bank (fictional relying party)', () => {
  let h: Harness;
  beforeAll(async () => { h = await makeHarness({ SERVE_WEB: 'true', DEMO_BANK: 'true' }); });
  afterAll(async () => { await h.close(); });

  it('serves its pages, labelled as fictional', async () => {
    for (const url of ['/bank', '/bank/apply', '/bank/decision']) {
      const r = await h.app.inject({ method: 'GET', url });
      expect(r.statusCode, url).toBe(200);
      expect(r.body, url).toMatch(/fictional/i);
    }
  });

  it('opens a (pretend) account only for a verified user, and never sees personal data', async () => {
    const ok = await h.signIn();
    const { auth } = await h.bindDevice(ok.token);
    await h.deviceLogin(ok.token, auth);
    await h.runVerification(ok.token, { scenario: 'pass' });
    const a = (await h.call('GET', `/bank/api/decision/${ok.userId}`)).body;
    expect(a).toMatchObject({ decision: 'approved', demo: true, identity: { verified: true } });
    expect(a.account.last4).toMatch(/^\d{4}$/);
    expect(JSON.stringify(a)).not.toMatch(/Morgan|Alex|documentNumber|phone|\+1868/);

    const held = await h.signIn();
    const d2 = await h.bindDevice(held.token);
    await h.deviceLogin(held.token, d2.auth);
    await h.runVerification(held.token, { scenario: 'face_mismatch' });
    expect((await h.call('GET', `/bank/api/decision/${held.userId}`)).body).toMatchObject({ decision: 'pending', account: null });

    const no = await h.signIn();
    const d3 = await h.bindDevice(no.token);
    await h.deviceLogin(no.token, d3.auth);
    await h.runVerification(no.token, { scenario: 'face_reject' });
    expect((await h.call('GET', `/bank/api/decision/${no.userId}`)).body).toMatchObject({ decision: 'declined', account: null });
  });

  it('rejects malformed ids and does not exist unless enabled', async () => {
    expect((await h.call('GET', '/bank/api/decision/not-an-id')).status).toBe(400);
    const off = await makeHarness({ SERVE_WEB: 'true' });
    try {
      expect((await off.call('GET', '/bank')).status).toBe(404);
      expect((await off.call('GET', '/bank/api/decision/PRF-AAAA-BBBB-CCCC')).status).toBe(404);
    } finally { await off.close(); }
  });
});
