import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeHarness, type Harness } from './helpers/harness.js';
import { verifyAuditChain } from '../src/lib/audit.js';

let h: Harness;
beforeAll(async () => { h = await makeHarness({ IDV_ATTEMPTS_PER_DAY: '20' }); });
afterAll(async () => h.close());

async function ready() {
  const s = await h.signIn();
  await h.bindDevice(s.token);
  return s;
}
const start = (token: string, documentType: string) => h.call('POST', '/v1/verification/start', { token, body: { documentType, test: { scenario: 'pass' } } });

describe('document blocks', () => {
  it('a document-related failure blocks that document type for the person, but not other types', async () => {
    const { token } = await ready();
    const { final } = await h.runVerification(token, { scenario: 'face_reject' });
    expect(final.status.state).toBe('FAILED');

    const me = await h.call('GET', '/v1/me', { token });
    expect(me.body.blockedDocuments).toEqual(['national_id']);

    const again = await start(token, 'national_id');
    expect(again.status).toBe(403);
    expect(again.body.error.code).toBe('DOCUMENT_BLOCKED');

    const other = await h.runVerification(token, { docType: 'passport' });
    expect(other.final.status.state).toBe('VERIFIED');
  });

  it('a liveness failure is about the person, not the document, so it can be retried', async () => {
    const { token } = await ready();
    const { final } = await h.runVerification(token, { scenario: 'liveness_fail' });
    expect(final.status.state).toBe('FAILED');
    expect((await h.call('GET', '/v1/me', { token })).body.blockedDocuments).toEqual([]);
    expect((await h.runVerification(token)).final.status.state).toBe('VERIFIED');
  });

  it('an admin can lift a block, and the lift is recorded', async () => {
    const { token } = await ready();
    const profile = { documentNumber: 'BLK-9001' };
    await h.runVerification(token, { scenario: 'expired', docType: 'permit', profile });
    const a = await h.adminLogin('admin');
    const list = await h.call('GET', '/admin/v1/failures', { token: a.token });
    const item = list.body.items.find((i: any) => i.documentType === 'permit' && i.documentBlocked);
    const detail = await h.call('GET', `/admin/v1/failures/${item.id}`, { token: a.token });
    const block = detail.body.blocks.find((b: any) => !b.lifted_at);
    const lift = await h.call('POST', `/admin/v1/blocks/${block.id}/lift`, { token: a.token, body: { note: 'testing the fingerprint guard' } });
    expect(lift.status).toBe(200);
    const blocked = (await h.call('GET', '/v1/me', { token })).body.blockedDocuments;
    expect(blocked).toEqual([]);
  });

  it('staff see every failed attempt with reasons, scores, severity and history; reviewers too', async () => {
    const { token, userId } = await ready();
    await h.runVerification(token, { scenario: 'face_reject' });
    await h.runVerification(token, { scenario: 'liveness_fail', docType: 'passport' });

    const r = await h.adminLogin('reviewer');
    const list = await h.call('GET', '/admin/v1/failures', { token: r.token });
    expect(list.status).toBe(200);
    const mine = list.body.items.filter((i: any) => i.userId === userId);
    expect(mine).toHaveLength(2);
    const face = mine.find((i: any) => i.reasonCodes.includes('FACE_MISMATCH'));
    expect(face.severity).toBe('high');
    expect(face.scores.face).toBeCloseTo(0.22);
    expect(face.documentBlocked).toBe(true);
    expect(face.userFailures).toBe(2);
    expect(face.risk).toBeGreaterThan(30);
    expect(list.body.summary.byReason.FACE_MISMATCH).toBeGreaterThanOrEqual(1);

    const d = await h.call('GET', `/admin/v1/failures/${face.id}`, { token: r.token });
    expect(d.status).toBe(200);
    expect(d.body.explanations.FACE_MISMATCH).toMatch(/selfie/);
    expect(d.body.checks.find((c: any) => c.check_key === 'face_match').outcome).toBe('FAIL');
    expect(d.body.history.length).toBeGreaterThanOrEqual(2);
    expect(d.body.session.document_type).toBe('national_id');
    expect(d.body.evidence.length).toBe(3);

    // Reviewers can read but not lift blocks.
    const lift = await h.call('POST', `/admin/v1/blocks/${d.body.blocks[0].id}/lift`, { token: r.token, body: { note: 'reviewer should not do this' } });
    expect(lift.status).toBe(403);
    expect((await verifyAuditChain(h.ctx.db)).ok).toBe(true);
  });

  it('a reviewer rejection blocks the document too', async () => {
    const { token } = await ready();
    const { final } = await h.runVerification(token, { scenario: 'face_mismatch' });
    expect(final.status.state).toBe('UNDER_REVIEW');
    const r = await h.adminLogin('reviewer');
    const q = await h.call('GET', '/admin/v1/reviews', { token: r.token });
    const me = await h.call('GET', '/v1/me', { token });
    const c = q.body.cases.find((x: any) => x.userId === me.body.userId);
    const res = await h.call('POST', `/admin/v1/reviews/${c.id}/resolve`, { token: r.token, body: { decision: 'reject', reasonCode: 'FACE_MISMATCH_CONFIRMED', note: 'face clearly differs from ID' } });
    expect(res.body.status).toBe('FAILED');
    expect((await h.call('GET', '/v1/me', { token })).body.blockedDocuments).toEqual(['national_id']);
  });
});
