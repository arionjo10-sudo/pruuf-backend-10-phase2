import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JPEG, makeHarness, type Harness } from './helpers/harness.js';
import { verifyAuditChain } from '../src/lib/audit.js';
import { expireDue } from '../src/services/verification.js';
import { purgeEvidence } from '../src/services/idv.js';

let h: Harness;
const SVC = 'svc-key-for-tests-0123456789';
beforeAll(async () => { h = await makeHarness({ SERVICE_API_KEYS: `issuer:${SVC}`, EVIDENCE_RETENTION_DAYS: '30' }); });
afterAll(async () => { await h.close(); });

async function citizen(scenario = 'pass', profile?: Record<string, string>) {
  const u = await h.signIn();
  const dev = await h.bindDevice(u.token);
  const r = await h.runVerification(u.token, { scenario, profile });
  return { ...u, ...dev, ...r };
}
const A = (t: string) => ({ token: t });
const reviewCase = async (admin: string, userId: string) => (await h.call('GET', '/admin/v1/reviews', A(admin))).body.cases.find((c: any) => c.userId === userId);
const status = async (token: string) => (await h.call('GET', '/v1/verification/status', { token })).body.state;

describe('admin authentication and roles', () => {
  it('rejects bad credentials the same way for unknown and known emails', async () => {
    const { token: _t } = await h.adminLogin('admin');
    const unknown = await h.call('POST', '/admin/v1/login', { body: { email: 'nobody@pruuf.test', password: 'whatever12345' } });
    const wrong = await h.call('POST', '/admin/v1/login', { body: { email: 'admin@pruuf.test', password: 'whatever12345' } });
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(unknown.body.error.message).toBe(wrong.body.error.message);
  });

  it('locks an account after five bad passwords, even for the right one', async () => {
    const { token } = await h.adminLogin('reviewer');
    expect(token).toBeDefined();
    const email = (await h.ctx.db.query<any>("SELECT email FROM admin_users WHERE role = 'reviewer' ORDER BY created_at DESC LIMIT 1")).rows[0].email;
    for (let i = 0; i < 5; i++) expect((await h.call('POST', '/admin/v1/login', { body: { email, password: 'wrong-password-1' } })).status).toBe(401);
    const locked = await h.call('POST', '/admin/v1/login', { body: { email, password: 'correct horse battery' } });
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe('ACCOUNT_LOCKED');
    // The lock lives in the key-value store (real-time expiry). Simulate the 15 minutes passing by removing it.
    const lockKey = [...((h.ctx.kv as any).m.keys() as Iterable<string>)].find((k) => k.startsWith('adminlock:'))!;
    expect(lockKey).toBeDefined();
    await h.ctx.kv.del(lockKey);
    expect((await h.call('POST', '/admin/v1/login', { body: { email, password: 'correct horse battery' } })).status).toBe(200);
  });

  it('enforces roles: reviewer reviews, admin suspends, auditor reads the log but not people', async () => {
    const rev = await h.adminLogin('reviewer');
    const adm = await h.adminLogin('admin');
    const aud = await h.adminLogin('auditor');
    const u = await citizen();
    expect((await h.call('GET', '/admin/v1/reviews')).status).toBe(401);
    expect((await h.call('GET', '/admin/v1/reviews', A(rev.token))).status).toBe(200);
    expect((await h.call('GET', '/admin/v1/reviews', A(aud.token))).status).toBe(403);
    expect((await h.call('GET', '/admin/v1/audit', A(rev.token))).status).toBe(403);
    expect((await h.call('GET', '/admin/v1/audit', A(aud.token))).status).toBe(200);
    expect((await h.call('GET', '/admin/v1/funnel', A(aud.token))).status).toBe(200);
    expect((await h.call('POST', `/admin/v1/users/${u.userId}/suspend`, { token: rev.token, body: { reason: 'long enough reason' } })).status).toBe(403);
    expect((await h.call('POST', `/admin/v1/users/${u.userId}/suspend`, { token: aud.token, body: { reason: 'long enough reason' } })).status).toBe(403);
    expect((await h.call('POST', '/admin/v1/users/lookup', { token: rev.token, body: { phone: u.phone } })).status).toBe(403);
    expect((await h.call('POST', `/admin/v1/users/${u.userId}/suspend`, { token: adm.token, body: { reason: 'long enough reason' } })).status).toBe(200);
  });

  it('does not accept a citizen session as an admin session, or the reverse', async () => {
    const u = await h.signIn();
    const adm = await h.adminLogin('admin');
    expect((await h.call('GET', '/admin/v1/funnel', A(u.token))).status).toBe(401);
    expect((await h.call('GET', '/v1/me', A(adm.token))).status).toBe(401);
  });
});

describe('manual review', () => {
  it('lists cases without personal data, then shows the decrypted case and audits the view', async () => {
    const rev = await h.adminLogin('reviewer');
    const u = await citizen('face_mismatch', { firstName: 'Marisol', lastName: 'Quashie', documentNumber: 'TT-REV-0001' });
    expect(u.final.status.state).toBe('UNDER_REVIEW');
    const c = await reviewCase(rev.token, u.userId);
    expect(c.reasonCodes).toEqual(['FACE_MATCH_LOW']);
    expect(JSON.stringify(c)).not.toMatch(/Marisol|Quashie|TT-REV/);

    const d = await h.call('GET', `/admin/v1/reviews/${c.id}`, A(rev.token));
    expect(d.body.identity).toMatchObject({ firstName: 'Marisol', lastName: 'Quashie', documentNumber: 'TT-REV-0001' });
    expect(d.body.checks.find((k: any) => k.check_key === 'face_match').outcome).toBe('INCONCLUSIVE');
    const viewed = (await h.ctx.db.query<any>("SELECT actor_id FROM audit_log WHERE action = 'admin.viewed_case' AND subject_id = $1", [c.id])).rows;
    expect(viewed[0].actor_id).toBe(rev.id);
  });

  it('serves evidence only to staff, with no-store, and audits each view', async () => {
    const rev = await h.adminLogin('reviewer');
    const u = await citizen('face_mismatch');
    const c = await reviewCase(rev.token, u.userId);
    const d = await h.call('GET', `/admin/v1/reviews/${c.id}`, A(rev.token));
    const ev = d.body.evidence.find((e: any) => e.kind === 'selfie');
    const res = await h.app.inject({ method: 'GET', url: `/admin/v1/evidence/${ev.id}`, headers: { authorization: `Bearer ${rev.token}` } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(Buffer.from(res.rawPayload).equals(JPEG)).toBe(true);
    expect((await h.app.inject({ method: 'GET', url: `/admin/v1/evidence/${ev.id}` })).statusCode).toBe(401);
    expect((await h.ctx.db.query("SELECT 1 FROM audit_log WHERE action = 'admin.viewed_evidence' AND subject_id = $1", [ev.id])).rowCount).toBe(1);
  });

  it('approves with a written reason: verified, manual basis, enhanced, case closed, evidence scheduled for deletion', async () => {
    const rev = await h.adminLogin('reviewer');
    const u = await citizen('face_mismatch');
    const c = await reviewCase(rev.token, u.userId);
    const short = await h.call('POST', `/admin/v1/reviews/${c.id}/resolve`, { token: rev.token, body: { decision: 'approve', reasonCode: 'FACE_OK', note: 'ok' } });
    expect(short.body.error.code).toBe('NOTE_REQUIRED');
    const ok = await h.call('POST', `/admin/v1/reviews/${c.id}/resolve`, { token: rev.token, body: { decision: 'approve', reasonCode: 'FACE_OK_MANUAL', note: 'Compared photo to selfie, same person.' } });
    expect(ok.body.status).toBe('VERIFIED');
    expect(await status(u.token)).toBe('VERIFIED');
    const v = (await h.ctx.db.query<any>('SELECT * FROM verifications WHERE user_id = $1', [u.userId])).rows[0];
    expect(v).toMatchObject({ decision_basis: 'manual_review', assurance_level: 'enhanced' });
    expect(v.verified_at).not.toBeNull();
    const t = (await h.ctx.db.query<any>("SELECT actor_type, actor_id, note FROM verification_transitions WHERE to_status = 'VERIFIED' AND verification_id = $1", [v.id])).rows[0];
    expect(t).toMatchObject({ actor_type: 'admin', actor_id: rev.id });
    expect(t.note).toMatch(/same person/);
    expect((await h.ctx.db.query("SELECT 1 FROM evidence e JOIN idv_sessions s ON s.id = e.idv_session_id WHERE s.user_id = $1 AND e.delete_after IS NOT NULL", [u.userId])).rowCount).toBe(3);
    const again = await h.call('POST', `/admin/v1/reviews/${c.id}/resolve`, { token: rev.token, body: { decision: 'reject', reasonCode: 'X_REASON', note: 'Changing my mind later.' } });
    expect(again.status).toBe(409);
  });

  it('rejects with a reason and the citizen sees only safe wording', async () => {
    const rev = await h.adminLogin('reviewer');
    const u = await citizen('face_mismatch');
    const c = await reviewCase(rev.token, u.userId);
    const r = await h.call('POST', `/admin/v1/reviews/${c.id}/resolve`, { token: rev.token, body: { decision: 'reject', reasonCode: 'FACE_NO_MATCH', note: 'Faces clearly differ on review.' } });
    expect(r.body.status).toBe('FAILED');
    const s = (await h.call('GET', '/v1/verification/status', A(u.token))).body;
    expect(s.state).toBe('FAILED');
    expect(JSON.stringify(s)).not.toMatch(/FACE_NO_MATCH|differ/);
    expect(s.canRetry).toBe(true);
  });

  it('refuses to approve a case flagged not overridable, though it can still be rejected', async () => {
    const rev = await h.adminLogin('reviewer');
    const u = await citizen('face_mismatch');
    const c = await reviewCase(rev.token, u.userId);
    await h.ctx.db.query('UPDATE review_cases SET overridable = false WHERE id = $1', [c.id]);
    const no = await h.call('POST', `/admin/v1/reviews/${c.id}/resolve`, { token: rev.token, body: { decision: 'approve', reasonCode: 'TRY_OVERRIDE', note: 'Trying to override a hard control.' } });
    expect(no.status).toBe(403);
    expect(no.body.error.code).toBe('NOT_OVERRIDABLE');
    expect(await status(u.token)).toBe('UNDER_REVIEW');
    expect((await h.call('POST', `/admin/v1/reviews/${c.id}/resolve`, { token: rev.token, body: { decision: 'reject', reasonCode: 'HARD_CONTROL', note: 'Rejecting per hard control.' } })).status).toBe(200);
  });

  it('is idempotent when a reviewer double-clicks approve', async () => {
    const rev = await h.adminLogin('reviewer');
    const u = await citizen('face_mismatch');
    const c = await reviewCase(rev.token, u.userId);
    const body = { decision: 'approve', reasonCode: 'FACE_OK_MANUAL', note: 'Compared photo to selfie, same person.' };
    const headers = { 'idempotency-key': 'resolve-idem-0001' };
    const [a, b] = [await h.call('POST', `/admin/v1/reviews/${c.id}/resolve`, { token: rev.token, body, headers }), await h.call('POST', `/admin/v1/reviews/${c.id}/resolve`, { token: rev.token, body, headers })];
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(b.body).toEqual(a.body);
  });
});

describe('suspend, reinstate, funnel, lookup', () => {
  it('suspends: record on hold, sessions revoked, downstream sees not verified; reinstates to verified', async () => {
    const adm = await h.adminLogin('admin');
    const u = await citizen();
    const s = await h.call('POST', `/admin/v1/users/${u.userId}/suspend`, { token: adm.token, body: { reason: 'Reported lost phone, precaution.' } });
    expect(s.body.status).toBe('SUSPENDED');
    expect((await h.call('GET', '/v1/me', A(u.token))).status).toBe(401);
    const svc = await h.call('GET', `/internal/v1/users/${u.userId}/assurance`, A(SVC));
    expect(svc.body).toMatchObject({ status: 'SUSPENDED', verified: false, assuranceLevel: null });
    const twice = await h.call('POST', `/admin/v1/users/${u.userId}/suspend`, { token: adm.token, body: { reason: 'Suspend again please.' } });
    expect(twice.status).toBe(409);
    expect(twice.body.error.code).toBe('ILLEGAL_STATE');
    const r = await h.call('POST', `/admin/v1/users/${u.userId}/reinstate`, { token: adm.token, body: { reason: 'Phone recovered, confirmed.' } });
    expect(r.body.status).toBe('VERIFIED');
    expect((await h.call('GET', `/internal/v1/users/${u.userId}/assurance`, A(SVC))).body.verified).toBe(true);
  });

  it('never lets a reinstatement outlive the expiry date', async () => {
    const adm = await h.adminLogin('admin');
    const u = await citizen();
    await h.call('POST', `/admin/v1/users/${u.userId}/suspend`, { token: adm.token, body: { reason: 'Suspended for a while.' } });
    await h.ctx.db.query('UPDATE verifications SET expires_at = $2 WHERE user_id = $1', [u.userId, new Date(h.clock.now.getTime() - 3_600_000)]);
    h.clock.advance(1000);
    const r = await h.call('POST', `/admin/v1/users/${u.userId}/reinstate`, { token: adm.token, body: { reason: 'Trying to bring back after expiry.' } });
    expect(r.body.status).toBe('EXPIRED');
  });

  it('requires a real reason, and rejects malformed user ids', async () => {
    const adm = await h.adminLogin('admin');
    const u = await citizen();
    expect((await h.call('POST', `/admin/v1/users/${u.userId}/suspend`, { token: adm.token, body: { reason: 'no' } })).body.error.code).toBe('NOTE_REQUIRED');
    expect((await h.call('POST', '/admin/v1/users/not-an-id/suspend', { token: adm.token, body: { reason: 'long enough reason' } })).status).toBe(400);
  });

  it('counts the funnel and finds a user by phone without exposing the number', async () => {
    const adm = await h.adminLogin('admin');
    const u = await citizen();
    const f = await h.call('GET', '/admin/v1/funnel', A(adm.token));
    expect(f.body.byStatus.VERIFIED).toBeGreaterThanOrEqual(1);
    const l = await h.call('POST', '/admin/v1/users/lookup', { token: adm.token, body: { phone: u.phone } });
    expect(l.body.userId).toBe(u.userId);
    expect(JSON.stringify(l.body)).not.toContain(u.phone.slice(-7));
    expect((await h.call('POST', '/admin/v1/users/lookup', { token: adm.token, body: { phone: '868 555 9999' } })).status).toBe(404);
  });
});

describe('internal API and events (the Phase 2 seam)', () => {
  it('requires a service credential', async () => {
    const u = await citizen();
    expect((await h.call('GET', `/internal/v1/users/${u.userId}/assurance`)).status).toBe(401);
    expect((await h.call('GET', `/internal/v1/users/${u.userId}/assurance`, A('wrong-key-wrong-key'))).status).toBe(403);
    expect((await h.call('GET', '/internal/v1/events', A(u.token))).status).toBe(403); // a citizen token is not a service key
  });

  it('returns assurance without any personal data', async () => {
    const u = await citizen('pass', { firstName: 'Zenobia', lastName: 'Pantin', documentNumber: 'TT-INT-0001' });
    const r = await h.call('GET', `/internal/v1/users/${u.userId}/assurance`, A(SVC));
    expect(r.body).toMatchObject({ userId: u.userId, status: 'VERIFIED', verified: true, assuranceLevel: 'enhanced', decisionBasis: 'automated', policyVersion: 'pruuf-policy-1.0', boundDevices: 1, strongestBinding: 'device_bound', scope: 'internal_verified_user_record' });
    expect(JSON.stringify(r.body)).not.toMatch(/Zenobia|Pantin|INT-0001|5550|868/);
    expect((await h.call('GET', '/internal/v1/users/PRF-AAAA-BBBB-CCCC/assurance', A(SVC))).status).toBe(404);
  });

  it('reports a verification as not live once its expiry has passed, even before the job runs', async () => {
    const u = await citizen();
    await h.ctx.db.query('UPDATE verifications SET expires_at = $2 WHERE user_id = $1', [u.userId, new Date(h.clock.now.getTime() - 60_000)]);
    h.clock.advance(1000);
    const r = await h.call('GET', `/internal/v1/users/${u.userId}/assurance`, A(SVC));
    expect(r.body).toMatchObject({ status: 'VERIFIED', verified: false, assuranceLevel: null });
  });

  it('serves an ordered, resumable events feed with no personal data in payloads', async () => {
    const u = await citizen('pass', { firstName: 'Ptolemy', documentNumber: 'TT-EVT-0001' });
    const all = (await h.call('GET', '/internal/v1/events?after=0&limit=500', A(SVC))).body;
    const mine = all.events.filter((e: any) => e.userId === u.userId).map((e: any) => e.type);
    expect(mine).toEqual(['user.created', 'device.bound', 'verification.verified']);
    expect(all.events.map((e: any) => e.seq)).toEqual([...all.events.map((e: any) => e.seq)].sort((a: number, b: number) => a - b));
    expect(JSON.stringify(all)).not.toMatch(/Ptolemy|EVT-0001|\+1868/);
    const page = (await h.call('GET', `/internal/v1/events?after=${all.nextCursor}`, A(SVC))).body;
    expect(page).toEqual({ events: [], nextCursor: all.nextCursor });
    const verified = all.events.find((e: any) => e.type === 'verification.verified' && e.userId === u.userId);
    expect(verified.payload).toMatchObject({ status: 'VERIFIED', assuranceLevel: 'enhanced' });
  });
});

describe('expiry and retention jobs', () => {
  it('expires a verification when its time is up and emits an event', async () => {
    const u = await citizen();
    h.clock.advance(731 * 86_400_000);
    expect(await expireDue(h.ctx)).toBeGreaterThanOrEqual(1);
    expect((await h.ctx.db.query<any>('SELECT status FROM verifications WHERE user_id = $1', [u.userId])).rows[0].status).toBe('EXPIRED');
    expect((await h.ctx.db.query("SELECT 1 FROM domain_events WHERE type = 'verification.expired' AND subject_id = $1", [u.userId])).rowCount).toBe(1);
    expect(await expireDue(h.ctx)).toBe(0); // idempotent
    h.clock.advance(-731 * 86_400_000);
  });

  it('caps the verification at the document expiry when that comes first', async () => {
    const short = await makeHarness({ VERIFICATION_MAX_AGE_DAYS: '3650' });
    try {
      const u = await short.signIn();
      await short.bindDevice(u.token);
      await short.runVerification(u.token);
      const v = (await short.ctx.db.query<any>('SELECT expires_at FROM verifications WHERE user_id = $1', [u.userId])).rows[0];
      expect(new Date(v.expires_at).toISOString()).toBe('2031-08-21T23:59:59.000Z');
    } finally { await short.close(); }
  });

  it('deletes evidence after the retention period, and the file is really gone', async () => {
    const u = await citizen();
    const keys = (await h.ctx.db.query<any>("SELECT e.storage_key FROM evidence e JOIN idv_sessions s ON s.id = e.idv_session_id WHERE s.user_id = $1", [u.userId])).rows.map((r: any) => r.storage_key);
    expect(keys.every((k: string) => h.raw.m.has(k))).toBe(true);
    expect(await purgeEvidence(h.ctx)).toBe(0); // not yet
    h.clock.advance(31 * 86_400_000);
    expect(await purgeEvidence(h.ctx)).toBeGreaterThanOrEqual(3);
    expect(keys.some((k: string) => h.raw.m.has(k))).toBe(false);
    const left = (await h.ctx.db.query<any>("SELECT storage_key, deleted_at FROM evidence e JOIN idv_sessions s ON s.id = e.idv_session_id WHERE s.user_id = $1", [u.userId])).rows;
    expect(left.every((r: any) => r.storage_key === 'deleted' && r.deleted_at)).toBe(true);
    h.clock.advance(-31 * 86_400_000);
  });

  it('keeps evidence for people still under review, and deletes it on request', async () => {
    const u = await citizen('face_mismatch');
    h.clock.advance(400 * 86_400_000);
    await purgeEvidence(h.ctx);
    h.clock.advance(-400 * 86_400_000);
    expect((await h.ctx.db.query("SELECT 1 FROM evidence e JOIN idv_sessions s ON s.id = e.idv_session_id WHERE s.user_id = $1 AND e.deleted_at IS NULL", [u.userId])).rowCount).toBe(3);
    const del = await h.call('POST', '/v1/me/evidence/delete', A(u.token));
    expect(del.body.deleted).toBe(3);
    expect((await h.ctx.db.query("SELECT 1 FROM evidence e JOIN idv_sessions s ON s.id = e.idv_session_id WHERE s.user_id = $1 AND e.deleted_at IS NULL", [u.userId])).rowCount).toBe(0);
    expect(await status(u.token)).toBe('UNDER_REVIEW'); // the decision record stays
  });
});

describe('audit log integrity', () => {
  it('verifies as intact, then detects an edited row, a deleted row and a rewritten head', async () => {
    const adm = await h.adminLogin('auditor');
    expect((await h.call('GET', '/admin/v1/audit/verify', A(adm.token))).body.ok).toBe(true);
    const total = (await verifyAuditChain(h.ctx.db)).checked;
    expect(total).toBeGreaterThan(50);

    await h.ctx.db.query("UPDATE audit_log SET action = 'tampered' WHERE seq = 3");
    const edited = await verifyAuditChain(h.ctx.db);
    expect(edited).toMatchObject({ ok: false, brokenAtSeq: 3 });
    await h.ctx.db.query("UPDATE audit_log SET action = (SELECT action FROM audit_log WHERE seq = 2) WHERE seq = 3"); // not the original, so still broken
    expect((await verifyAuditChain(h.ctx.db)).ok).toBe(false);
  });

  it('detects a deleted row on a fresh instance', async () => {
    const f = await makeHarness();
    try {
      await f.signIn();
      await f.signIn();
      expect((await verifyAuditChain(f.ctx.db)).ok).toBe(true);
      await f.ctx.db.query('DELETE FROM audit_log WHERE seq = 2');
      expect((await verifyAuditChain(f.ctx.db)).ok).toBe(false);
    } finally { await f.close(); }
  });

  it('detects the newest entries being removed (head no longer matches)', async () => {
    const f = await makeHarness();
    try {
      await f.signIn();
      const last = (await f.ctx.db.query<any>('SELECT max(seq) AS m FROM audit_log')).rows[0].m;
      await f.ctx.db.query('DELETE FROM audit_log WHERE seq = $1', [last]);
      expect((await verifyAuditChain(f.ctx.db)).ok).toBe(false);
    } finally { await f.close(); }
  });

  it('does not put raw personal data or secrets in audit details', async () => {
    const u = await citizen('pass', { firstName: 'Archibald', lastName: 'Ramdhanie', documentNumber: 'TT-AUD-0001' });
    const dump = JSON.stringify((await h.ctx.db.query('SELECT * FROM audit_log')).rows);
    expect(dump).not.toMatch(/Archibald|Ramdhanie|AUD-0001/);
    expect(dump).not.toContain(u.phone);
    expect(dump).not.toContain(u.token);
  });
});
