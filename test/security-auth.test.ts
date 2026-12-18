import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeHarness, type Harness } from './helpers/harness.js';
import { createAdmin } from '../src/services/admin.js';
import { stepOf, totpAt } from '../src/lib/totp.js';
import { sha256Hex } from '../src/lib/crypto.js';

let h: Harness;
beforeAll(async () => { h = await makeHarness(); });
afterAll(async () => { await h.close(); });
// Every test injects from one fake address, so give each its own fresh per-address allowance.
beforeEach(async () => { for (const k of ['adminlogin', 'adminreset', 'adminmfa']) await h.ctx.kv.del(`rl:${k}:ip:127.0.0.1`); });

const PW = 'correct horse battery';
const mkAdmin = async (role: 'reviewer' | 'admin' | 'auditor' = 'admin') => {
  const email = `${role}-${Math.random().toString(16).slice(2, 8)}@pruuf.test`;
  const id = await createAdmin(h.ctx, { email, name: `${role} tester`, role, password: PW });
  return { email, id };
};
const login = async (email: string, password = PW) => h.call('POST', '/admin/v1/login', { body: { email, password } });
const tokenFor = async (role: 'reviewer' | 'admin' | 'auditor' = 'admin') => {
  const a = await mkAdmin(role);
  const r = await login(a.email);
  return { ...a, token: r.body.token as string };
};

const CITIZEN_ROUTES: [string, string][] = [
  ['GET', '/v1/me'], ['POST', '/v1/auth/logout'], ['POST', '/v1/devices/register/options'], ['POST', '/v1/devices/auth/options'],
  ['POST', '/v1/verification/start'], ['GET', '/v1/verification/status'], ['GET', '/v1/verification/current'], ['POST', '/v1/verification/appeal'], ['POST', '/v1/me/evidence/delete'],
];
const ADMIN_ROUTES: [string, string][] = [
  ['GET', '/admin/v1/funnel'], ['GET', '/admin/v1/reviews'], ['GET', '/admin/v1/appeals'], ['GET', '/admin/v1/me'], ['GET', '/admin/v1/staff'], ['POST', '/admin/v1/password'],
  ['POST', '/admin/v1/assist'], ['GET', '/admin/v1/assisted'], ['POST', '/admin/v1/logout'],
];

describe('broken authentication: tokens', () => {
  it('refuses every protected route with no token, a junk token, the wrong scheme or a token placed in the URL or a cookie', async () => {
    for (const [m, u] of [...CITIZEN_ROUTES, ...ADMIN_ROUTES]) {
      const body = m === 'POST' ? { body: {} } : {};
      expect((await h.call(m as any, u, body)).status, `${m} ${u} no token`).toBe(401);
      expect((await h.call(m as any, u, { ...body, token: 'x'.repeat(43) })).status, `${m} ${u} junk`).toBe(401);
      expect((await h.call(m as any, u, { ...body, headers: { authorization: 'Basic dXNlcjpwYXNz' } })).status, `${m} ${u} basic`).toBe(401);
    }
    const u = await h.signIn();
    expect((await h.call('GET', `/v1/me?token=${u.token}&access_token=${u.token}`)).status).toBe(401);
    expect((await h.call('GET', '/v1/me', { headers: { cookie: `token=${u.token}; session=${u.token}` } })).status).toBe(401);
    expect((await h.call('GET', '/v1/me', { token: u.token })).status).toBe(200);
  });

  it('keeps a citizen token out of the staff console and a staff token out of the citizen API', async () => {
    const u = await h.signIn();
    const a = await tokenFor('admin');
    for (const [m, p] of ADMIN_ROUTES) expect((await h.call(m as any, p, { token: u.token, body: m === 'POST' ? {} : undefined })).status, `citizen on ${p}`).toBe(401);
    for (const [m, p] of CITIZEN_ROUTES) expect((await h.call(m as any, p, { token: a.token, body: m === 'POST' ? {} : undefined })).status, `staff on ${p}`).toBe(401);
  });

  it('ends a citizen session on the server at sign out, and after it expires', async () => {
    const u = await h.signIn();
    expect((await h.call('POST', '/v1/auth/logout', { token: u.token, body: {} })).status).toBe(200);
    expect((await h.call('GET', '/v1/me', { token: u.token })).status).toBe(401);
    const v = await h.signIn();
    h.clock.advance(3 * 3_600_000);
    expect((await h.call('GET', '/v1/me', { token: v.token })).status).toBe(401);
  });

  it('stores only a hash of each token, so a database leak hands out no live sessions', async () => {
    const a = await tokenFor('admin');
    const u = await h.signIn();
    const rows = (await h.ctx.db.query<any>('SELECT token_hash FROM admin_sessions UNION ALL SELECT token_hash FROM user_sessions')).rows.map((r) => r.token_hash);
    expect(rows).not.toContain(a.token);
    expect(rows).not.toContain(u.token);
    expect(rows).toContain(sha256Hex(a.token));
  });
});

describe('broken authentication: staff sessions', () => {
  it('sign out revokes the token on the server, not just in the browser', async () => {
    const a = await tokenFor();
    expect((await h.call('GET', '/admin/v1/funnel', { token: a.token })).status).toBe(200);
    expect((await h.call('POST', '/admin/v1/logout', { token: a.token, body: {} })).status).toBe(200);
    expect((await h.call('GET', '/admin/v1/funnel', { token: a.token })).status).toBe(401);
  });

  it('signs out after 30 idle minutes but keeps working while it is used', async () => {
    const a = await tokenFor();
    h.clock.advance(20 * 60_000);
    expect((await h.call('GET', '/admin/v1/funnel', { token: a.token })).status).toBe(200);
    h.clock.advance(20 * 60_000);
    expect((await h.call('GET', '/admin/v1/funnel', { token: a.token })).status).toBe(200);
    h.clock.advance(31 * 60_000);
    const r = await h.call('GET', '/admin/v1/funnel', { token: a.token });
    expect(r.status).toBe(401);
    expect((await h.call('GET', '/admin/v1/funnel', { token: a.token })).status).toBe(401);
  });

  it('keeps at most three live sessions per person, newest first', async () => {
    const a = await mkAdmin();
    const toks: string[] = [];
    for (let i = 0; i < 4; i++) { toks.push((await login(a.email)).body.token); h.clock.advance(1000); }
    expect((await h.call('GET', '/admin/v1/me', { token: toks[0]! })).status).toBe(401);
    for (const t of toks.slice(1)) expect((await h.call('GET', '/admin/v1/me', { token: t })).status).toBe(200);
  });

  it('kills a disabled person’s live sessions at once', async () => {
    const boss = await tokenFor('admin');
    const victim = await tokenFor('reviewer');
    expect((await h.call('GET', '/admin/v1/reviews', { token: victim.token })).status).toBe(200);
    expect((await h.call('POST', `/admin/v1/staff/${victim.id}/disable`, { token: boss.token, body: { disabled: true } })).status).toBe(200);
    expect((await h.call('GET', '/admin/v1/reviews', { token: victim.token })).status).toBe(401);
    expect((await login(victim.email)).status).toBe(401);
  });

  it('stops roles escalating: only an administrator manages staff', async () => {
    const rev = await tokenFor('reviewer');
    const aud = await tokenFor('auditor');
    const target = await mkAdmin('reviewer');
    for (const t of [rev.token, aud.token]) {
      expect((await h.call('GET', '/admin/v1/staff', { token: t })).status).toBe(403);
      expect((await h.call('POST', `/admin/v1/staff/${target.id}/reset-code`, { token: t, body: {} })).status).toBe(403);
      expect((await h.call('POST', `/admin/v1/staff/${target.id}/reset-mfa`, { token: t, body: {} })).status).toBe(403);
      expect((await h.call('POST', `/admin/v1/staff/${target.id}/disable`, { token: t, body: { disabled: true } })).status).toBe(403);
    }
  });

  it('limits sign-in guesses per address and per email, whatever the account lock does', async () => {
    const a = await mkAdmin();
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await h.call('POST', '/admin/v1/login', { body: { email: a.email, password: `wrong-guess-${i}-xyz` } })).status;
    expect([429]).toContain(last);
    const lim = await h.call('POST', '/admin/v1/login', { body: { email: a.email, password: PW } });
    expect(lim.status).toBe(429);
    expect(lim.headers['retry-after']).toBeDefined();
  });

  it('shrugs off injection in the sign-in form', async () => {
    for (const email of ["admin@pruuf.test' OR '1'='1", 'a@b.co"; DROP TABLE admin_users;--', '../../etc/passwd@x.co']) {
      const r = await h.call('POST', '/admin/v1/login', { body: { email, password: "' OR 1=1 --" } });
      expect(r.status).toBeLessThan(500);
      expect(r.body.token).toBeUndefined();
    }
    expect((await h.ctx.db.query('SELECT 1 FROM admin_users LIMIT 1')).rows.length).toBeGreaterThan(0);
  });
});

describe('citizen sign-in: codes and ownership', () => {
  it('locks a text-message code after three wrong tries and never accepts it twice', async () => {
    const phone = '868 555 0191';
    const e164 = '+18685550191';
    const r = await h.call('POST', '/v1/auth/otp/request', { body: { phone, consent: true } });
    const code = h.sms.codeFor(e164)!;
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 3; i++) expect((await h.call('POST', '/v1/auth/otp/verify', { body: { challengeId: r.body.challengeId, code: wrong } })).status).toBeGreaterThanOrEqual(400);
    expect((await h.call('POST', '/v1/auth/otp/verify', { body: { challengeId: r.body.challengeId, code } })).status).toBeGreaterThanOrEqual(400);
    const ok = await h.signIn('868 555 0192');
    expect(ok.token).toBeDefined();
  });

  it('refuses to reuse a code that already signed someone in', async () => {
    const phone = '868 555 0193';
    const e164 = '+18685550193';
    const r = await h.call('POST', '/v1/auth/otp/request', { body: { phone, consent: true } });
    const code = h.sms.codeFor(e164)!;
    expect((await h.call('POST', '/v1/auth/otp/verify', { body: { challengeId: r.body.challengeId, code } })).status).toBe(200);
    expect((await h.call('POST', '/v1/auth/otp/verify', { body: { challengeId: r.body.challengeId, code } })).status).toBeGreaterThanOrEqual(400);
  });

  it('does not let one person read or change another person’s check', async () => {
    const a = await h.signIn();
    await h.bindDevice(a.token);
    const run = await h.runVerification(a.token, { scenario: 'pass' });
    const b = await h.signIn();
    await h.bindDevice(b.token);
    const peek = await h.call('GET', `/v1/verification/${run.idvId}`, { token: b.token });
    expect([403, 404]).toContain(peek.status);
    const up = await h.upload(`/v1/verification/${run.idvId}/liveness`, b.token, Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0, 1, 2, 3]));
    expect([403, 404, 409, 400]).toContain(up.status);
    const mine = await h.call('GET', `/v1/verification/${run.idvId}`, { token: a.token });
    expect(mine.status).toBe(200);
  });
});

describe('password change', () => {
  it('needs the current password, enforces the policy, and signs out every other device', async () => {
    const a = await mkAdmin();
    const s1 = (await login(a.email)).body.token;
    const s2 = (await login(a.email)).body.token;
    expect((await h.call('POST', '/admin/v1/password', { token: s1, body: { current: 'not-my-password-1', next: 'a brand new passphrase' } })).status).toBe(401);
    for (const weak of ['short', 'aaaaaaaaaaaaaaaa', 'password1234', PW]) expect((await h.call('POST', '/admin/v1/password', { token: s1, body: { current: PW, next: weak } })).status, weak).toBe(400);
    const ok = await h.call('POST', '/admin/v1/password', { token: s1, body: { current: PW, next: 'a brand new passphrase' } });
    expect(ok.status).toBe(200);
    expect((await h.call('GET', '/admin/v1/me', { token: s1 })).status).toBe(200);
    expect((await h.call('GET', '/admin/v1/me', { token: s2 })).status).toBe(401);
    expect((await login(a.email, PW)).status).toBe(401);
    expect((await login(a.email, 'a brand new passphrase')).status).toBe(200);
  });
});

describe('password reset', () => {
  it('has no public “forgot password” that mails a link, so there is no link to poison or guess', async () => {
    for (const p of ['/admin/v1/forgot', '/admin/v1/forgot-password', '/admin/v1/reset/request', '/v1/auth/password/reset']) expect([404, 400]).toContain((await h.call('POST', p, { body: { email: 'a@b.co' } })).status);
  });

  it('works once, for the right person, and signs the old password out everywhere', async () => {
    const boss = await tokenFor('admin');
    const t = await mkAdmin('reviewer');
    const old = (await login(t.email)).body.token;
    const issued = await h.call('POST', `/admin/v1/staff/${t.id}/reset-code`, { token: boss.token, body: {} });
    expect(issued.status).toBe(200);
    const code = issued.body.code as string;
    expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    const stored = (await h.ctx.db.query<any>('SELECT code_hash FROM admin_resets WHERE admin_id = $1', [t.id])).rows;
    expect(JSON.stringify(stored)).not.toContain(code.replace(/-/g, ''));
    const wrongPerson = await mkAdmin('reviewer');
    expect((await h.call('POST', '/admin/v1/reset', { body: { email: wrongPerson.email, code, newPassword: 'another long passphrase' } })).status).toBe(400);
    expect((await h.call('POST', '/admin/v1/reset', { body: { email: t.email, code, newPassword: 'short' } })).status).toBe(400);
    const done = await h.call('POST', '/admin/v1/reset', { body: { email: t.email, code, newPassword: 'another long passphrase' } });
    expect(done.status).toBe(200);
    expect((await h.call('GET', '/admin/v1/me', { token: old })).status).toBe(401);
    expect((await login(t.email, PW)).status).toBe(401);
    expect((await login(t.email, 'another long passphrase')).status).toBe(200);
    expect((await h.call('POST', '/admin/v1/reset', { body: { email: t.email, code, newPassword: 'yet another long passphrase' } })).status).toBe(400);
  });

  it('answers every failure the same way, so the form cannot be used to find staff emails', async () => {
    const boss = await tokenFor('admin');
    const t = await mkAdmin('reviewer');
    await h.call('POST', `/admin/v1/staff/${t.id}/reset-code`, { token: boss.token, body: {} });
    const a = await h.call('POST', '/admin/v1/reset', { body: { email: t.email, code: 'AAAA-BBBB-CCCC', newPassword: 'another long passphrase' } });
    const b = await h.call('POST', '/admin/v1/reset', { body: { email: 'nobody@pruuf.test', code: 'AAAA-BBBB-CCCC', newPassword: 'another long passphrase' } });
    expect(a.status).toBe(400);
    expect(b.status).toBe(400);
    expect(a.body.error.code).toBe(b.body.error.code);
    expect(a.body.error.message).toBe(b.body.error.message);
  });

  it('expires after 30 minutes, and a newer code cancels the older one', async () => {
    const boss = await tokenFor('admin');
    const t = await mkAdmin('reviewer');
    const c1 = (await h.call('POST', `/admin/v1/staff/${t.id}/reset-code`, { token: boss.token, body: {} })).body.code;
    const c2 = (await h.call('POST', `/admin/v1/staff/${t.id}/reset-code`, { token: boss.token, body: {} })).body.code;
    expect((await h.call('POST', '/admin/v1/reset', { body: { email: t.email, code: c1, newPassword: 'another long passphrase' } })).status).toBe(400);
    h.clock.advance(31 * 60_000);
    expect((await h.call('POST', '/admin/v1/reset', { body: { email: t.email, code: c2, newPassword: 'another long passphrase' } })).status).toBe(400);
  });

  it('cannot be guessed: five wrong tries per email in 15 minutes, then it stops answering', async () => {
    const boss = await tokenFor('admin');
    const t = await mkAdmin('reviewer');
    await h.call('POST', `/admin/v1/staff/${t.id}/reset-code`, { token: boss.token, body: {} });
    const out: number[] = [];
    for (let i = 0; i < 7; i++) out.push((await h.call('POST', '/admin/v1/reset', { body: { email: t.email, code: `AAAA-BBBB-CC${i}${i}`, newPassword: 'another long passphrase' } })).status);
    expect(out.slice(0, 5).every((s) => s === 400)).toBe(true);
    expect(out[6]).toBe(429);
  });

  it('lets an administrator rescue a locked-out colleague, but not themselves', async () => {
    const boss = await tokenFor('admin');
    expect((await h.call('POST', `/admin/v1/staff/${boss.id}/reset-code`, { token: boss.token, body: {} })).status).toBe(403);
    expect((await h.call('POST', `/admin/v1/staff/${boss.id}/reset-mfa`, { token: boss.token, body: {} })).status).toBe(403);
    const t = await mkAdmin('reviewer');
    for (let i = 0; i < 5; i++) await login(t.email, `wrong-password-${i}x`);
    expect((await login(t.email)).status).toBe(429);
    const code = (await h.call('POST', `/admin/v1/staff/${t.id}/reset-code`, { token: boss.token, body: {} })).body.code;
    expect((await h.call('POST', '/admin/v1/reset', { body: { email: t.email, code, newPassword: 'another long passphrase' } })).status).toBe(200);
    expect((await login(t.email, 'another long passphrase')).status).toBe(200);
  });
});

describe('authenticator app (second step)', () => {
  const enrol = async (token: string) => {
    const s = await h.call('POST', '/admin/v1/mfa/start', { token, body: {} });
    expect(s.status).toBe(200);
    expect(s.body.otpauthUri).toMatch(/^otpauth:\/\/totp\//);
    const secret = s.body.secret as string;
    const ok = await h.call('POST', '/admin/v1/mfa/confirm', { token, body: { code: totpAt(secret, stepOf(h.clock.now.getTime())) } });
    return { secret, ok };
  };

  it('gives no token at the password step once an authenticator is set up', async () => {
    const a = await tokenFor();
    const { secret, ok } = await enrol(a.token);
    expect(ok.status).toBe(200);
    const one = await login(a.email);
    expect(one.status).toBe(200);
    expect(one.body.token).toBeUndefined();
    expect(one.body.mfaRequired).toBe(true);
    const challenge = one.body.challenge as string;
    expect((await h.call('POST', '/admin/v1/login/mfa', { body: { challenge, code: '000000' } })).status).toBe(401);
    h.clock.advance(31_000);
    const two = await h.call('POST', '/admin/v1/login/mfa', { body: { challenge, code: totpAt(secret, stepOf(h.clock.now.getTime())) } });
    expect(two.status).toBe(200);
    expect((await h.call('GET', '/admin/v1/funnel', { token: two.body.token })).status).toBe(200);
    // the same code cannot be replayed on a fresh sign-in
    const again = await login(a.email);
    expect((await h.call('POST', '/admin/v1/login/mfa', { body: { challenge: again.body.challenge, code: totpAt(secret, stepOf(h.clock.now.getTime())) } })).status).toBe(401);
  });

  it('ends the sign-in after five wrong codes, even if the sixth is right', async () => {
    const a = await tokenFor();
    const { secret } = await enrol(a.token);
    h.clock.advance(31_000);
    const challenge = (await login(a.email)).body.challenge as string;
    for (let i = 0; i < 5; i++) await h.call('POST', '/admin/v1/login/mfa', { body: { challenge, code: '000000' } });
    expect((await h.call('POST', '/admin/v1/login/mfa', { body: { challenge, code: totpAt(secret, stepOf(h.clock.now.getTime())) } })).status).toBe(401);
  });

  it('keeps the secret encrypted at rest, and an administrator can clear a lost phone', async () => {
    const boss = await tokenFor('admin');
    const a = await tokenFor('reviewer');
    const { secret } = await enrol(a.token);
    const row = (await h.ctx.db.query<any>('SELECT mfa_secret_enc FROM admin_users WHERE id = $1', [a.id])).rows[0];
    expect(row.mfa_secret_enc).not.toContain(secret);
    expect((await h.call('POST', `/admin/v1/staff/${a.id}/reset-mfa`, { token: boss.token, body: {} })).status).toBe(200);
    const next = await login(a.email);
    expect(next.body.token).toBeDefined();
  });
});

describe('authenticator app required by the deployment', () => {
  let r: Harness;
  beforeAll(async () => { r = await makeHarness({ ADMIN_MFA_REQUIRED: 'true' }); });
  afterAll(async () => { await r.close(); });

  it('lets a new staff session do nothing but set the authenticator up', async () => {
    const email = 'req@pruuf.test';
    await createAdmin(r.ctx, { email, name: 'Req', role: 'admin', password: PW });
    const l = await r.call('POST', '/admin/v1/login', { body: { email, password: PW } });
    expect(l.body.mfaSetupRequired).toBe(true);
    const t = l.body.token as string;
    for (const p of ['/admin/v1/funnel', '/admin/v1/reviews', '/admin/v1/appeals', '/admin/v1/staff', '/admin/v1/assisted']) {
      const x = await r.call('GET', p, { token: t });
      expect(x.status, p).toBe(403);
      expect(x.body.error.code).toBe('MFA_SETUP_REQUIRED');
    }
    expect((await r.call('POST', '/admin/v1/password', { token: t, body: { current: PW, next: 'a brand new passphrase' } })).status).toBe(403);
    const s = await r.call('POST', '/admin/v1/mfa/start', { token: t, body: {} });
    const c = await r.call('POST', '/admin/v1/mfa/confirm', { token: t, body: { code: totpAt(s.body.secret, stepOf(r.clock.now.getTime())) } });
    expect(c.status).toBe(200);
    expect((await r.call('GET', '/admin/v1/funnel', { token: t })).status).toBe(200);
  });
});
