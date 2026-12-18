import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JPEG, makeHarness, type Harness } from './helpers/harness.js';
import { signHmacHex } from '../src/lib/crypto.js';
import { reconcileStuck } from '../src/services/idv.js';
import { expireDue } from '../src/services/verification.js';

let h: Harness;
beforeAll(async () => { h = await makeHarness({ IDV_ATTEMPTS_PER_DAY: '3' }); });
afterAll(async () => { await h.close(); });

async function user() {
  const u = await h.signIn();
  await h.bindDevice(u.token);
  return u;
}
const state = (r: { final: any }) => r.final.status.state as string;

describe('decisions per scenario', () => {
  it.each([
    ['pass', 'VERIFIED'],
    ['expired', 'FAILED'],
    ['face_reject', 'FAILED'],
    ['liveness_fail', 'FAILED'],
    ['unsupported', 'FAILED'],
    ['face_mismatch', 'UNDER_REVIEW'],
    ['unreadable', 'UNDER_REVIEW'],
  ])('%s -> %s', async (scenario, expected) => {
    const u = await user();
    expect(state(await h.runVerification(u.token, { scenario }))).toBe(expected);
  });

  it('shows the citizen safe wording and never the internal reason', async () => {
    const u = await user();
    const r = await h.runVerification(u.token, { scenario: 'expired' });
    expect(r.final.status.message).toBe('This document has expired. Please use a valid one.');
    const review = await user();
    const rr = await h.runVerification(review.token, { scenario: 'face_mismatch' });
    expect(JSON.stringify(rr.final)).not.toMatch(/FACE|MATCH|score/i);
    expect(rr.final.status.message).toMatch(/checking your details/);
  });

  it('accepts a passport (no back side) and rejects a back upload for it', async () => {
    const u = await user();
    const s = await h.call('POST', '/v1/verification/start', { token: u.token, body: { documentType: 'passport', test: { scenario: 'pass' } } });
    expect(s.body.needsBack).toBe(false);
    const id = s.body.idvSessionId;
    expect((await h.upload(`/v1/verification/${id}/document/front`, u.token, JPEG)).body.nextStep).toBe('liveness');
    expect((await h.upload(`/v1/verification/${id}/document/back`, u.token, JPEG)).status).toBe(409);
    expect((await h.upload(`/v1/verification/${id}/liveness`, u.token, JPEG)).body.status.state).toBe('VERIFIED');
  });

  it('stores identity only for verified or under-review people, never for failed attempts', async () => {
    const ok = await user();
    const failed = await user();
    await h.runVerification(ok.token, { profile: { lastName: 'Zebediah' } });
    await h.runVerification(failed.token, { scenario: 'expired', profile: { lastName: 'Zebediah' } });
    const idn = (id: string) => h.ctx.db.query('SELECT 1 FROM identities WHERE user_id = $1', [id]);
    expect((await idn(ok.userId)).rowCount).toBe(1);
    expect((await idn(failed.userId)).rowCount).toBe(0);
  });

  it('encrypts identity fields and evidence at rest', async () => {
    const u = await user();
    await h.runVerification(u.token, { profile: { lastName: 'Quillfeather', documentNumber: 'TT7654321' } });
    const row = (await h.ctx.db.query<any>('SELECT * FROM identities WHERE user_id = $1', [u.userId])).rows[0];
    expect(JSON.stringify(row)).not.toMatch(/Quillfeather|7654321/);
    expect(row.doc_fingerprint).toMatch(/^[0-9a-f]{64}$/);
    for (const buf of h.raw.m.values()) expect(buf.includes(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 7, 7, 7, 7]))).toBe(false);
    const ev = (await h.ctx.db.query<any>("SELECT e.storage_key FROM evidence e JOIN idv_sessions s ON s.id = e.idv_session_id WHERE s.user_id = $1", [u.userId])).rows;
    expect(ev).toHaveLength(3);
    expect((await h.ctx.vault.get(ev[0].storage_key)).equals(JPEG)).toBe(true);
  });

  it('records every check with provider and policy versions', async () => {
    const u = await user();
    await h.runVerification(u.token);
    const rows = (await h.ctx.db.query<any>('SELECT c.* FROM check_results c JOIN verifications v ON v.id = c.verification_id WHERE v.user_id = $1', [u.userId])).rows;
    expect(rows.length).toBeGreaterThanOrEqual(8);
    expect(rows.every((r: any) => r.policy_version === 'pruuf-policy-1.0' && r.provider === 'mock' && r.provider_version)).toBe(true);
  });
});

describe('duplicate documents', () => {
  it('sends the second person to manual review, with a neutral message and no way for a reviewer to wave it through', async () => {
    const a = await user();
    const b = await user();
    const same = { documentNumber: 'TT-DUP-0001' };
    expect(state(await h.runVerification(a.token, { scenario: 'duplicate', profile: same }))).toBe('VERIFIED');
    const second = await h.runVerification(b.token, { scenario: 'duplicate', profile: { documentNumber: 'tt dup 0001' } }); // formatting differs
    expect(state(second)).toBe('UNDER_REVIEW');
    expect(second.final.status.message).not.toMatch(/duplicate|another|already/i);
    const c = (await h.ctx.db.query<any>('SELECT * FROM review_cases c JOIN verifications v ON v.id = c.verification_id WHERE v.user_id = $1', [b.userId])).rows[0];
    expect(c.overridable).toBe(false);
    expect(c.holder_user_id).toBe(a.userId);
    expect(c.reason_codes).toContain('DUPLICATE_DOCUMENT');
  });

  it('lets exactly one of two simultaneous users be verified; the other waits for a person', async () => {
    const a = await user();
    const b = await user();
    const same = { documentNumber: 'TT-RACE-0002' };
    const [ra, rb] = await Promise.all([h.runVerification(a.token, { profile: same }), h.runVerification(b.token, { profile: same })]);
    expect([state(ra), state(rb)].sort()).toEqual(['UNDER_REVIEW', 'VERIFIED']);
  });

  describe('the ownership review', () => {
    const setup = async (num: string, applicantProfile: Record<string, unknown> = {}) => {
      const holder = await user();
      const applicant = await user();
      await h.runVerification(holder.token, { scenario: 'duplicate', profile: { documentNumber: num } });
      await h.runVerification(applicant.token, { scenario: 'duplicate', profile: { documentNumber: num, ...applicantProfile } });
      const caseId = (await h.ctx.db.query<any>('SELECT c.id FROM review_cases c JOIN verifications v ON v.id = c.verification_id WHERE v.user_id = $1', [applicant.userId])).rows[0].id as string;
      return { holder, applicant, caseId };
    };
    const resolve = (token: string, caseId: string, body: Record<string, unknown>) => h.call('POST', `/admin/v1/reviews/${caseId}/resolve`, { token, body, headers: { 'idempotency-key': `k-${Math.random()}` } });

    it('shows both accounts side by side to staff', async () => {
      const { holder, applicant, caseId } = await setup('TT-SBS-0004');
      const adm = await h.adminLogin('admin');
      const d = (await h.call('GET', `/admin/v1/reviews/${caseId}`, { token: adm.token })).body;
      expect(d.duplicate.holder.userId).toBe(holder.userId);
      expect(d.duplicate.applicant.userId).toBe(applicant.userId);
      expect(d.duplicate.holder.status).toBe('VERIFIED');
      expect(d.duplicate.holder.name).toBeTruthy();
      expect(typeof d.duplicate.sameDateOfBirth).toBe('boolean');
    });

    it('only an administrator can decide, and approving needs the in-person ownership check and a real note', async () => {
      const { caseId } = await setup('TT-ROLE-0005');
      const rev = await h.adminLogin('reviewer');
      expect((await resolve(rev.token, caseId, { decision: 'reject', reasonCode: 'OTHER', note: 'Not sure about this one at all' })).body.error.code).toBe('ADMIN_ONLY');
      expect((await resolve(rev.token, caseId, { decision: 'approve', reasonCode: 'REVIEWER_CONFIRMED_MATCH', note: 'Looks fine to me, let it through', ownershipChecked: true })).body.error.code).toBe('ADMIN_ONLY');
      const adm = await h.adminLogin('admin');
      expect((await resolve(adm.token, caseId, { decision: 'approve', reasonCode: 'REVIEWER_CONFIRMED_MATCH', note: 'Checked their ID at the branch counter.' })).body.error.code).toBe('OWNERSHIP_CHECK_REQUIRED');
      expect((await resolve(adm.token, caseId, { decision: 'approve', reasonCode: 'REVIEWER_CONFIRMED_MATCH', note: 'too short', ownershipChecked: true })).body.error.code).toBe('NOTE_REQUIRED');
    });

    it('approving verifies the applicant and suspends the account that held the document first', async () => {
      const { holder, applicant, caseId } = await setup('TT-OWN-0006');
      const adm = await h.adminLogin('admin');
      const r = await resolve(adm.token, caseId, { decision: 'approve', reasonCode: 'DOCUMENT_CHECKED_MANUALLY', note: 'Real owner came to the branch with the original ID and matched the photo.', ownershipChecked: true });
      expect(r.status).toBe(200);
      expect((await h.call('GET', '/v1/verification/status', { token: applicant.token })).body.state).toBe('VERIFIED');
      const hv = (await h.ctx.db.query<any>('SELECT status FROM verifications WHERE user_id = $1 AND superseded_at IS NULL', [holder.userId])).rows[0];
      expect(hv.status).toBe('SUSPENDED');
    });

    it('rejecting fails the applicant, blocks the document for them, and leaves the holder alone', async () => {
      const { holder, applicant, caseId } = await setup('TT-REJ-0007');
      const adm = await h.adminLogin('admin');
      const r = await resolve(adm.token, caseId, { decision: 'reject', reasonCode: 'SUSPECTED_FRAUD', note: 'Could not show the original document.' });
      expect(r.status).toBe(200);
      expect((await h.call('GET', '/v1/verification/status', { token: applicant.token })).body.state).toBe('FAILED');
      expect((await h.ctx.db.query<any>('SELECT status FROM verifications WHERE user_id = $1 AND superseded_at IS NULL', [holder.userId])).rows[0].status).toBe('VERIFIED');
      expect((await h.ctx.db.query<any>('SELECT 1 FROM document_blocks WHERE user_id = $1 AND lifted_at IS NULL', [applicant.userId])).rowCount).toBe(1);
    });
  });

  it('allows the same person to re-verify with the same document after expiry', async () => {
    const u = await user();
    const doc = { documentNumber: 'TT-SELF-0003' };
    expect(state(await h.runVerification(u.token, { profile: doc }))).toBe('VERIFIED');
    await h.ctx.db.query('UPDATE verifications SET expires_at = $2 WHERE user_id = $1', [u.userId, new Date(h.clock.now.getTime() - 86_400_000)]);
    expect(await expireDue(h.ctx)).toBeGreaterThanOrEqual(1);
    expect((await h.call('GET', '/v1/verification/status', { token: u.token })).body.state).toBe('EXPIRED');
    expect(state(await h.runVerification(u.token, { profile: doc }))).toBe('VERIFIED');
    const hist = (await h.ctx.db.query<any>('SELECT status, superseded_at FROM verifications WHERE user_id = $1 ORDER BY created_at', [u.userId])).rows;
    expect(hist.map((r: any) => r.status)).toEqual(['EXPIRED', 'VERIFIED']);
    expect(hist.filter((r: any) => r.superseded_at === null)).toHaveLength(1);
  });
});

describe('attempts, retries and guards', () => {
  it('allows a retry after FAILED, keeps history, and caps attempts per day', async () => {
    const u = await user();
    // A failed document is blocked for this person, so each retry uses a different one.
    expect(state(await h.runVerification(u.token, { scenario: 'expired' }))).toBe('FAILED');
    expect(state(await h.runVerification(u.token, { scenario: 'expired', docType: 'permit' }))).toBe('FAILED');
    expect(state(await h.runVerification(u.token, { scenario: 'pass', docType: 'passport' }))).toBe('VERIFIED');
    const fourth = await h.call('POST', '/v1/verification/start', { token: u.token, body: { documentType: 'passport' } });
    expect(fourth.status).toBe(429);
    expect(fourth.body.error.code).toBe('IDV_ATTEMPT_LIMIT');
    expect((await h.ctx.db.query('SELECT 1 FROM verifications WHERE user_id = $1', [u.userId])).rowCount).toBe(3);
  });

  it('refuses a new attempt while one is verified or under review', async () => {
    const u = await user();
    await h.runVerification(u.token);
    const again = await h.call('POST', '/v1/verification/start', { token: u.token, body: { documentType: 'national_id' } });
    expect(again.body.error.code).toBe('VERIFICATION_ACTIVE');
  });

  it('keeps test scenarios out of reach when dev endpoints are off', async () => {
    const prodLike = await makeHarness({ DEV_ENDPOINTS: 'false' });
    try {
      const u = await prodLike.signIn();
      await prodLike.bindDevice(u.token);
      const r = await prodLike.call('POST', '/v1/verification/start', { token: u.token, body: { documentType: 'national_id', test: { scenario: 'pass' } } });
      expect(r.body.error.code).toBe('TEST_OPTIONS_DISABLED');
    } finally { await prodLike.close(); }
  });

  it('validates images by content, size, step order and ownership', async () => {
    const u = await user();
    const other = await user();
    const s = await h.call('POST', '/v1/verification/start', { token: u.token, body: { documentType: 'national_id' } });
    const id = s.body.idvSessionId;
    expect((await h.upload(`/v1/verification/${id}/document/front`, u.token, Buffer.from('<html>not an image</html>'.repeat(5)))).body.error.code).toBe('IMAGE_TYPE');
    expect((await h.upload(`/v1/verification/${id}/document/front`, u.token, Buffer.concat([JPEG, Buffer.alloc(9 * 1024 * 1024)]))).status).toBe(413);
    expect((await h.upload(`/v1/verification/${id}/liveness`, u.token, JPEG)).status).toBe(409); // before documents
    expect((await h.upload(`/v1/verification/${id}/document/back`, u.token, JPEG)).status).toBe(409); // before front
    expect((await h.upload(`/v1/verification/${id}/document/front`, other.token, JPEG)).status).toBe(404); // not theirs
    expect((await h.upload(`/v1/verification/${id}/document/front`, u.token, JPEG)).status).toBe(200);
    expect((await h.upload(`/v1/verification/${id}/document/front`, u.token, JPEG)).status).toBe(200); // same photo again: a retry
    expect((await h.upload(`/v1/verification/${id}/document/front`, u.token, Buffer.concat([JPEG, Buffer.from([9])]))).status).toBe(409); // a different photo: already done
  });

  it('is idempotent on start: same key and body returns the same session, a different body is refused', async () => {
    const u = await user();
    const key = 'idem-key-start-0001';
    const body = { documentType: 'national_id' };
    const a = await h.call('POST', '/v1/verification/start', { token: u.token, body, headers: { 'idempotency-key': key } });
    const b = await h.call('POST', '/v1/verification/start', { token: u.token, body, headers: { 'idempotency-key': key } });
    expect(b.body.idvSessionId).toBe(a.body.idvSessionId);
    expect((await h.ctx.db.query('SELECT 1 FROM idv_sessions WHERE user_id = $1', [u.userId])).rowCount).toBe(1);
    const c = await h.call('POST', '/v1/verification/start', { token: u.token, body: { documentType: 'passport' }, headers: { 'idempotency-key': key } });
    expect(c.status).toBe(422);
    expect((await h.call('POST', '/v1/verification/start', { token: u.token, body, headers: { 'idempotency-key': 'x' } })).body.error.code).toBe('BAD_IDEMPOTENCY_KEY');
  });

  it('does not let two simultaneous liveness submissions both reach the provider', async () => {
    const u = await user();
    const s = await h.call('POST', '/v1/verification/start', { token: u.token, body: { documentType: 'passport', test: { scenario: 'pass' } } });
    const id = s.body.idvSessionId;
    await h.upload(`/v1/verification/${id}/document/front`, u.token, JPEG);
    const rs = await Promise.all([h.upload(`/v1/verification/${id}/liveness`, u.token, JPEG), h.upload(`/v1/verification/${id}/liveness`, u.token, JPEG)]);
    // The loser is either refused or, if it arrives after the winner claimed the step, treated as a retry of the same photo.
    expect(rs.every((r) => [200, 409].includes(r.status))).toBe(true);
    expect(rs.some((r) => r.status === 200)).toBe(true);
    expect((await h.ctx.db.query("SELECT 1 FROM audit_log WHERE action = 'idv.liveness_submitted' AND subject_id = $1", [id])).rowCount).toBe(1);
    expect((await h.ctx.db.query("SELECT 1 FROM evidence e WHERE e.kind = 'selfie' AND e.idv_session_id = $1", [id])).rowCount).toBeGreaterThanOrEqual(1);
  });
});

describe('asynchronous provider and webhook trust', () => {
  let a: Harness;
  beforeAll(async () => { a = await makeHarness({ MOCK_IDV_ASYNC: 'true' }); });
  afterAll(async () => { await a.close(); });

  const secret = 'test-webhook-secret';
  const signed = (body: object, key = secret) => {
    const raw = JSON.stringify(body);
    return { raw, headers: { 'content-type': 'application/json', 'x-idswyft-signature': signHmacHex(key, raw) } };
  };
  const post = (raw: string, headers: Record<string, string>) => a.app.inject({ method: 'POST', url: '/v1/webhooks/idv', headers, payload: raw });
  async function pendingSession(scenario = 'pass') {
    const u = await a.signIn();
    await a.bindDevice(u.token);
    const r = await a.runVerification(u.token, { scenario });
    const ref = (await a.ctx.db.query<any>('SELECT provider_ref FROM idv_sessions WHERE id = $1', [r.idvId])).rows[0].provider_ref as string;
    return { ...u, ...r, ref };
  }

  it('stays pending until the provider is done, then decides through the webhook', async () => {
    const s = await pendingSession();
    expect(s.final.pending).toBe(true);
    expect((await a.call('GET', `/v1/verification/${s.idvId}`, { token: s.token })).body.session).toBe('PROCESSING');
    expect((await a.call('GET', '/v1/verification/status', { token: s.token })).body.state).toBe('IN_PROGRESS');
    await a.idv.deliverPending();
    expect((await a.call('GET', '/v1/verification/status', { token: s.token })).body.state).toBe('VERIFIED');
  });

  it('rejects a webhook with a bad, missing or wrong-key signature and audits it', async () => {
    const s = await pendingSession();
    const body = { event_id: 'e1', verification_id: s.ref };
    const good = signed(body);
    expect((await post(good.raw, { 'content-type': 'application/json' })).statusCode).toBe(403);
    expect((await post(good.raw, { ...good.headers, 'x-idswyft-signature': 'deadbeef' })).statusCode).toBe(403);
    const wrongKey = signed(body, 'another-secret');
    expect((await post(wrongKey.raw, wrongKey.headers)).statusCode).toBe(403);
    const tampered = good.raw.replace('e1', 'e2'); // signature no longer matches the bytes
    expect((await post(tampered, good.headers)).statusCode).toBe(403);
    expect((await a.ctx.db.query("SELECT 1 FROM audit_log WHERE action = 'webhook.rejected'")).rowCount).toBeGreaterThanOrEqual(4);
  });

  it('cannot be used to force an outcome: a validly signed "success" webhook before the provider is ready changes nothing', async () => {
    const s = await pendingSession('face_reject');
    const w = signed({ event_id: 'force-1', verification_id: s.ref, status: 'COMPLETE', final_result: 'verified' });
    expect((await post(w.raw, w.headers)).json()).toMatchObject({ processed: true, pending: true });
    expect((await a.call('GET', '/v1/verification/status', { token: s.token })).body.state).toBe('IN_PROGRESS');
    await a.idv.deliverPending();
    expect((await a.call('GET', '/v1/verification/status', { token: s.token })).body.state).toBe('FAILED'); // our policy, from provider data
  });

  it('ignores a replayed event id and an unknown verification id', async () => {
    const s = await pendingSession();
    const w = signed({ event_id: 'replay-1', verification_id: s.ref });
    expect((await post(w.raw, w.headers)).json()).toMatchObject({ processed: true });
    expect((await post(w.raw, w.headers)).json()).toEqual({ duplicate: true });
    const unknown = signed({ event_id: 'u-1', verification_id: 'mock_does-not-exist' });
    expect((await post(unknown.raw, unknown.headers)).json()).toEqual({ ignored: true });
  });

  it('records one decision even if the webhook and the poll race', async () => {
    const s = await pendingSession();
    await a.idv.deliverPending();
    const w = signed({ event_id: 'race-1', verification_id: s.ref });
    await Promise.all([post(w.raw, w.headers), a.call('GET', `/v1/verification/${s.idvId}`, { token: s.token }), post(w.raw, w.headers)]);
    const n = (await a.ctx.db.query<any>("SELECT count(*) AS n FROM verification_transitions t JOIN verifications v ON v.id = t.verification_id WHERE v.user_id = $1 AND t.to_status = 'VERIFIED'", [s.userId])).rows[0].n;
    expect(Number(n)).toBe(1);
    const ev = (await a.ctx.db.query<any>("SELECT count(*) AS n FROM domain_events WHERE type = 'verification.verified' AND subject_id = $1", [s.userId])).rows[0].n;
    expect(Number(ev)).toBe(1);
  });

  it('recovers from a lost webhook through the reconciliation job', async () => {
    const s = await pendingSession();
    const sink = a.idv.sink;
    a.idv.sink = undefined; // the webhook never arrives
    await a.idv.deliverPending();
    a.idv.sink = sink;
    expect((await a.call('GET', '/v1/verification/status', { token: s.token })).body.state).toBe('IN_PROGRESS');
    expect(await reconcileStuck(a.ctx, 60)).toBe(0); // too fresh to touch
    a.clock.advance(120_000);
    expect(await reconcileStuck(a.ctx, 60)).toBeGreaterThanOrEqual(1);
    expect((await a.call('GET', '/v1/verification/status', { token: s.token })).body.state).toBe('VERIFIED');
  });
});
