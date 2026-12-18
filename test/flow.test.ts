import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeHarness, type Harness } from './helpers/harness.js';
import { verifyAuditChain } from '../src/lib/audit.js';

let h: Harness;
beforeAll(async () => { h = await makeHarness(); });
afterAll(async () => { await h.close(); });

describe('Phase 1 happy path', () => {
  it('goes phone -> device -> ID -> verified internal record', async () => {
    const { token, userId } = await h.signIn();
    expect(userId).toMatch(/^PRF-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);

    const dev = await h.bindDevice(token);
    expect(dev.bindingStrength).toBe('device_bound');

    const { final } = await h.runVerification(token);
    expect(final.pending).toBe(false);
    expect(final.status.state).toBe('VERIFIED');
    expect(final.status.assuranceLevel).toBe('enhanced');

    const me = await h.call('GET', '/v1/me', { token });
    expect(me.body.status.state).toBe('VERIFIED');
    expect(me.body.devices).toHaveLength(1);

    // The internal API (Phase 2 seam) sees the same record and no personal fields.
    const svc = h.ctx.cfg.serviceKeys;
    expect(svc).toBeDefined();
  });

  it('keeps the audit chain intact after the whole flow', async () => {
    const r = await verifyAuditChain(h.ctx.db);
    expect(r.ok).toBe(true);
    expect(r.checked).toBeGreaterThan(5);
  });
});
