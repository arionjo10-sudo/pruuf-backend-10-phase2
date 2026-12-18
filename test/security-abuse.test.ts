import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeHarness, type Harness } from './helpers/harness.js';
import { createAdmin, adminLogin, viewEvidence, requireAdmin } from '../src/services/admin.js';
import { requestOtp } from '../src/services/phone.js';

const PW = 'correct horse battery';
const alertsOf = async (h: Harness, kind: string) => (await h.ctx.db.query<any>('SELECT * FROM security_alerts WHERE kind = $1 ORDER BY created_at', [kind])).rows;
const mk = async (h: Harness, role: 'reviewer' | 'admin' | 'auditor' = 'reviewer') => {
  const email = `${role}-${Math.random().toString(16).slice(2, 8)}@pruuf.test`;
  const id = await createAdmin(h.ctx, { email, name: `${role} tester`, role, password: PW });
  return { email, id };
};
const code = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e: any) { return e.code ?? e.message; } };

describe('text-message pumping', () => {
  let h: Harness;
  beforeAll(async () => { h = await makeHarness({ OTP_PREFIX_PER_HOUR: '5', OTP_SUBNET_PER_HOUR: '8', SMS_DAILY_BUDGET: '500' }); });
  afterAll(async () => { await h.close(); });
  const ask = (phone: string, ip: string) => requestOtp(h.ctx, { phone, consent: true, ip });

  it('stops a run of numbers from one block, tells staff, and leaves everyone else alone', async () => {
    const res: string[] = [];
    for (let n = 101; n <= 107; n++) res.push(await code(ask(`868 555 0${n}`, `10.0.${n}.1`)));
    expect(res.slice(0, 5).every((r) => r === 'ok')).toBe(true);
    expect(res.slice(5)).toEqual(['RATE_LIMITED', 'RATE_LIMITED']);
    const al = await alertsOf(h, 'sms_pumping_suspected');
    expect(al).toHaveLength(1);
    expect(al[0].severity).toBe('high');
    expect(al[0].count).toBe(2); // repeats count up on one alert, not one line each
    expect(await code(ask('868 666 0101', '10.9.9.9'))).toBe('ok'); // a different block
    expect(JSON.stringify(al)).not.toMatch(/868|\+1/); // never a phone number in an alert
  });

  it('caps how many different numbers one network can try, even if each number looks ordinary', async () => {
    const out: string[] = [];
    for (let n = 0; n < 10; n++) out.push(await code(ask(`868 ${300 + n * 7} ${String(4100 + n * 13)}`, '192.168.5.7')));
    expect(out.filter((r) => r === 'ok')).toHaveLength(8);
    expect(out.slice(8)).toEqual(['RATE_LIMITED', 'RATE_LIMITED']);
    // a neighbour on the same /24 shares the allowance; another network does not
    expect(await code(ask('868 291 9999', '192.168.5.200'))).toBe('RATE_LIMITED');
    expect(await code(ask('868 292 9998', '192.168.6.1'))).toBe('ok');
  });

  it('warns at 80% of the day’s budget and refuses at 100%, so a flood cannot run up the bill', async () => {
    const h2 = await makeHarness({ SMS_DAILY_BUDGET: '10' });
    try {
      const out: string[] = [];
      for (let n = 0; n < 12; n++) out.push(await code(requestOtp(h2.ctx, { phone: `868 ${400 + n * 9} ${String(3200 + n * 17)}`, consent: true, ip: `10.${n}.0.1` })));
      expect(out.filter((r) => r === 'ok')).toHaveLength(10);
      expect(out.slice(10)).toEqual(['SMS_BUSY', 'SMS_BUSY']);
      expect(await alertsOf(h2, 'sms_budget_warning')).toHaveLength(1);
      expect((await alertsOf(h2, 'sms_budget_reached'))[0].count).toBe(2);
      expect(h2.sms.sent.length).toBe(10); // nothing was sent past the budget
    } finally { await h2.close(); }
  });
});

describe('staff sign-in: a stranger cannot lock the real person out', () => {
  let h: Harness;
  beforeAll(async () => { h = await makeHarness({ ADMIN_ACCOUNT_FAILS_PER_HOUR: '12' }); });
  afterAll(async () => { await h.close(); });

  it('locks the guessing address, not the account', async () => {
    const a = await mk(h);
    const office = '203.0.113.10', attacker = '198.51.100.99';
    expect(await code(adminLogin(h.ctx, a.email, PW, office))).toBe('ok');
    const bad: string[] = [];
    for (let i = 0; i < 6; i++) bad.push(await code(adminLogin(h.ctx, a.email, `guess-number-${i}-xyz`, attacker)));
    expect(bad.slice(0, 5)).toEqual(Array(5).fill('UNAUTHENTICATED'));
    expect(bad[5]).toBe('ACCOUNT_LOCKED');
    expect(await code(adminLogin(h.ctx, a.email, PW, attacker))).toBe('ACCOUNT_LOCKED'); // even the right password, from the attacker's address
    expect(await code(adminLogin(h.ctx, a.email, PW, office))).toBe('ok'); // the real person is unaffected
    expect(await code(adminLogin(h.ctx, a.email, PW, '203.0.113.77'))).toBe('ok'); // and so is a new address that has not been guessing
  });

  it('when many addresses guess at one account, new addresses are closed out and staff are told', async () => {
    const a = await mk(h);
    const home = '203.0.113.50';
    expect(await code(adminLogin(h.ctx, a.email, PW, home))).toBe('ok');
    for (let n = 0; n < 12; n++) await code(adminLogin(h.ctx, a.email, `spray-guess-${n}-abc`, `198.51.100.${n}`));
    expect(await code(adminLogin(h.ctx, a.email, PW, '198.51.100.200'))).toBe('ACCOUNT_LOCKED'); // an unfamiliar address, right password
    expect(await code(adminLogin(h.ctx, a.email, PW, home))).toBe('ok'); // an address it has seen before still works
    const al = await alertsOf(h, 'staff_password_spray');
    expect(al.some((x: any) => x.subject === a.id && x.severity === 'high')).toBe(true);
  });

  it('a new password starts a clean slate', async () => {
    const a = await mk(h, 'admin');
    const boss = await mk(h, 'admin');
    const ip = '198.51.100.150';
    for (let i = 0; i < 5; i++) await code(adminLogin(h.ctx, a.email, `wrong-pass-${i}-qq`, ip));
    expect(await code(adminLogin(h.ctx, a.email, PW, ip))).toBe('ACCOUNT_LOCKED');
    const bossTok = (await adminLogin(h.ctx, boss.email, PW, '203.0.113.1')) as any;
    const issued = await h.call('POST', `/admin/v1/staff/${a.id}/reset-code`, { token: bossTok.token, body: {} });
    await h.call('POST', '/admin/v1/reset', { body: { email: a.email, code: issued.body.code, newPassword: 'a fresh long passphrase' } });
    expect(await code(adminLogin(h.ctx, a.email, 'a fresh long passphrase', ip))).toBe('ok');
  });
});

describe('ID photo browsing', () => {
  let h: Harness;
  beforeAll(async () => { h = await makeHarness({ EVIDENCE_VIEWS_PER_HOUR: '4', EVIDENCE_ALERT_PEOPLE_PER_HOUR: '2' }); });
  afterAll(async () => { await h.close(); });

  it('limits how many photos one person opens an hour, and alerts on opening many different people’s', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const u = await h.signIn(); await h.bindDevice(u.token);
      await h.runVerification(u.token, { scenario: 'pass' });
      ids.push(...(await h.ctx.db.query<any>('SELECT e.id FROM evidence e JOIN idv_sessions s ON s.id = e.idv_session_id WHERE s.user_id = $1', [u.userId])).rows.map((r) => r.id));
    }
    expect(ids.length).toBeGreaterThanOrEqual(6);
    const rev = await mk(h);
    const tok = ((await adminLogin(h.ctx, rev.email, PW, '203.0.113.5')) as any).token as string;
    const sess = await requireAdmin(h.ctx, `Bearer ${tok}`, ['reviewer']);
    const out: string[] = [];
    for (const id of ids.slice(0, 6)) out.push(await code(viewEvidence(h.ctx, sess, id)));
    expect(out.slice(0, 4).every((r) => r === 'ok')).toBe(true);
    expect(out.slice(4)).toEqual(['EVIDENCE_LIMIT', 'EVIDENCE_LIMIT']);
    expect((await alertsOf(h, 'evidence_bulk_view')).length).toBeGreaterThanOrEqual(1);
    // over HTTP the limit answers 429 and the image is not returned
    const r = await h.call('GET', `/admin/v1/evidence/${ids[5]}`, { token: tok });
    expect(r.status).toBe(429);
  });
});

describe('staff codes for helping people', () => {
  let h: Harness;
  beforeAll(async () => { h = await makeHarness({ ASSIST_CODES_PER_DAY: '3' }); });
  afterAll(async () => { await h.close(); });
  it('stops one helper making dozens a day and raises an alert', async () => {
    const t = await h.adminLogin('reviewer');
    const out: number[] = [];
    for (let i = 0; i < 5; i++) out.push((await h.call('POST', '/admin/v1/assist', { token: t.token, body: {} })).status);
    expect(out).toEqual([200, 200, 200, 429, 429]);
    expect((await alertsOf(h, 'assist_volume'))[0].count).toBe(2);
  });
});

describe('duplicate documents', () => {
  let h: Harness;
  beforeAll(async () => { h = await makeHarness(); });
  afterAll(async () => { await h.close(); });
  it('tells staff when a document already held by one person is tried by another, with both accounts, and counts repeats', async () => {
    const mkUser = async () => { const u = await h.signIn(); await h.bindDevice(u.token); return u; };
    const owner = await mkUser(); const t1 = await mkUser(); const t2 = await mkUser();
    const same = { documentNumber: 'TT-STOLEN-77' };
    await h.runVerification(owner.token, { scenario: 'duplicate', profile: same });
    await h.runVerification(t1.token, { scenario: 'duplicate', profile: same });
    await h.runVerification(t2.token, { scenario: 'duplicate', profile: same });
    const al = await alertsOf(h, 'duplicate_document');
    expect(al).toHaveLength(1);
    expect(al[0].count).toBe(2);
    expect(al[0].detail.holderUserId).toBe(owner.userId);
    expect(JSON.stringify(al)).not.toContain('STOLEN');
    expect(JSON.stringify(al[0].subject)).not.toContain('TT-');
  });
});

describe('the alerts feed', () => {
  let h: Harness;
  beforeAll(async () => { h = await makeHarness(); });
  afterAll(async () => { await h.close(); });
  it('is for administrators and auditors, needs a note to close, and shows on the dashboard count', async () => {
    const { raiseAlert } = await import('../src/services/alerts.js');
    await raiseAlert(h.ctx, 'assist_volume', 'medium', 'someone', { who: 'x' });
    const admin = await h.adminLogin('admin'), aud = await h.adminLogin('auditor'), rev = await h.adminLogin('reviewer');
    expect((await h.call('GET', '/admin/v1/alerts', { token: rev.token })).status).toBe(403);
    const list = await h.call('GET', '/admin/v1/alerts?resolved=false', { token: aud.token });
    expect(list.status).toBe(200);
    expect(list.body.alerts.length).toBeGreaterThan(0);
    const id = list.body.alerts[0].id;
    expect((await h.call('POST', `/admin/v1/alerts/${id}/resolve`, { token: aud.token, body: { note: 'checked it' } })).status).toBe(403);
    expect((await h.call('POST', `/admin/v1/alerts/${id}/resolve`, { token: admin.token, body: { note: 'x' } })).status).toBe(400);
    expect((await h.call('GET', '/admin/v1/funnel', { token: admin.token })).body.alerts.open).toBeGreaterThan(0);
    expect((await h.call('POST', `/admin/v1/alerts/${id}/resolve`, { token: admin.token, body: { note: 'Spoke to the helper; busy day.' } })).status).toBe(200);
    expect((await h.call('POST', `/admin/v1/alerts/${id}/resolve`, { token: admin.token, body: { note: 'closing it again' } })).status).toBe(409);
  });
});
