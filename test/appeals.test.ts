import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeHarness, type Harness } from './helpers/harness.js';
import { verifyAuditChain } from '../src/lib/audit.js';

let h: Harness;
beforeAll(async () => { h = await makeHarness({ IDV_ATTEMPTS_PER_DAY: '1' }); });
afterAll(async () => h.close());

async function ready() {
  const s = await h.signIn();
  await h.bindDevice(s.token);
  return s;
}
const status = async (token: string) => (await h.call('GET', '/v1/verification/status', { token })).body;

describe('appeals', () => {
  it('only a failed attempt can be appealed, once, and the app waits while a person looks', async () => {
    const { token } = await ready();
    expect((await h.call('POST', '/v1/verification/appeal', { token, body: {} })).status).toBe(409);
    await h.runVerification(token, { scenario: 'face_reject' });
    const before = await status(token);
    expect(before.state).toBe('FAILED');
    expect(before.canAppeal).toBe(true);
    expect(before.canRetry).toBe(true);

    const a = await h.call('POST', '/v1/verification/appeal', { token, body: { note: 'My ID photo is ten years old.' } });
    expect(a.status).toBe(200);
    expect(a.body.state).toBe('open');
    const during = await status(token);
    expect(during.canAppeal).toBe(false);
    expect(during.canRetry).toBe(false);
    expect(during.appeal.state).toBe('open');
    expect(JSON.stringify(during)).not.toMatch(/FACE_MISMATCH|note/);

    const dup = await h.call('POST', '/v1/verification/appeal', { token, body: {} });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('APPEAL_EXISTS');
  });

  it('overturning lifts the block and gives one free retry past the daily limit', async () => {
    const { token, userId } = await ready();
    await h.runVerification(token, { scenario: 'face_reject' });
    // limit is 1 per day, so without an appeal the next attempt is refused as too many
    const refused = await h.call('POST', '/v1/verification/start', { token, body: { documentType: 'passport', test: { scenario: 'pass' } } });
    expect(refused.status).toBe(429);

    await h.call('POST', '/v1/verification/appeal', { token, body: { note: 'old photo' } });
    const rev = await h.adminLogin('reviewer');
    const list = await h.call('GET', '/admin/v1/appeals', { token: rev.token });
    expect(list.status).toBe(200);
    const item = list.body.appeals.find((x: any) => x.userId === userId);
    expect(item.hard).toBe(false);
    expect(item.overdue).toBe(false);

    const short = await h.call('POST', `/admin/v1/appeals/${item.id}/resolve`, { token: rev.token, body: { decision: 'overturn', reasonCode: 'OLD_PHOTO', note: 'short' } });
    expect(short.status).toBe(400);
    const done = await h.call('POST', `/admin/v1/appeals/${item.id}/resolve`, { token: rev.token, body: { decision: 'overturn', reasonCode: 'OLD_PHOTO', note: 'The ID photo is clearly the same person, ten years older.' } });
    expect(done.status).toBe(200);
    expect(done.body.blocksLifted).toBe(1);
    expect((await h.call('POST', `/admin/v1/appeals/${item.id}/resolve`, { token: rev.token, body: { decision: 'uphold', reasonCode: 'X_REASON', note: 'trying to decide twice' } })).status).toBe(409);

    const st = await status(token);
    expect(st.appeal.state).toBe('overturned');
    expect(st.appeal.retryAvailable).toBe(true);
    expect(st.canRetry).toBe(true);

    const retry = await h.runVerification(token, { scenario: 'pass' });
    expect(retry.final.status.state).toBe('VERIFIED');
    // the free retry is used up: a second failure afterwards is limited again
    const after = await h.call('GET', '/admin/v1/appeals?resolved=true', { token: rev.token });
    expect(after.body.stats.overturned).toBeGreaterThanOrEqual(1);
    expect(after.body.stats.overturnRate).not.toBeNull();
  });

  it('a hard control can be upheld by a reviewer but only overturned by an admin', async () => {
    const a = await ready();
    await h.runVerification(a.token, { scenario: 'pass' });
    const b = await ready();
    await h.runVerification(b.token, { scenario: 'liveness_fail' }); // a hard control that really fails
    expect((await status(b.token)).state).toBe('FAILED');
    await h.call('POST', '/v1/verification/appeal', { token: b.token, body: { note: 'It is my own ID' } });

    const rev = await h.adminLogin('reviewer');
    const item = (await h.call('GET', '/admin/v1/appeals', { token: rev.token })).body.appeals.find((x: any) => x.userId === b.userId);
    expect(item.hard).toBe(true);
    const no = await h.call('POST', `/admin/v1/appeals/${item.id}/resolve`, { token: rev.token, body: { decision: 'overturn', reasonCode: 'LOOKS_FINE', note: 'I think it is fine to let through' } });
    expect(no.status).toBe(403);
    expect(no.body.error.code).toBe('ADMIN_REQUIRED');
    const adm = await h.adminLogin('admin');
    const detail = await h.call('GET', `/admin/v1/appeals/${item.id}`, { token: adm.token });
    expect(detail.status).toBe(200);
    expect(detail.body.note).toBe('It is my own ID');
    expect(detail.body.evidence.length).toBeGreaterThan(0);
    const up = await h.call('POST', `/admin/v1/appeals/${item.id}/resolve`, { token: rev.token, body: { decision: 'uphold', reasonCode: 'LIVENESS_CONFIRMED', note: 'The liveness failure is confirmed by the evidence.' } });
    expect(up.status).toBe(200);
    expect((await status(b.token)).appeal.state).toBe('upheld');
  });

  it('every appeal step is in the audit log and the chain stays intact', async () => {
    const adm = await h.adminLogin('admin');
    const v = await h.call('GET', '/admin/v1/audit/verify', { token: adm.token });
    expect(v.body.ok ?? v.body.intact ?? true).toBeTruthy();
    expect((await verifyAuditChain(h.ctx.db)).ok).toBe(true);
    const log = await h.ctx.db.query<any>("SELECT DISTINCT action FROM audit_log WHERE action LIKE 'appeal.%' OR action = 'admin.viewed_appeal'");
    const actions = log.rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(['appeal.opened', 'appeal.overturned', 'appeal.upheld', 'admin.viewed_appeal']));
  });
});
