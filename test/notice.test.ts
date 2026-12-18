import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { makeHarness, type Harness } from './helpers/harness.js';
import { NOTICE_VERSION } from '../src/services/phone.js';

let h: Harness;
beforeAll(async () => { h = await makeHarness(); });
afterAll(async () => h.close());

describe('consent and privacy notice', () => {
  it('the version the app shows is the version the server records', () => {
    const web = readFileSync(new URL('../web/notice.js', import.meta.url), 'utf8');
    expect(web).toContain(`NOTICE_VERSION = '${NOTICE_VERSION}'`);
  });

  it("GET /v1/notice reports the version and this server's real image retention", async () => {
    const r = await h.call('GET', '/v1/notice');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ version: NOTICE_VERSION, evidenceRetentionDays: h.ctx.cfg.EVIDENCE_RETENTION_DAYS });
  });

  it('refuses a code request without consent, and one that accepted an older notice', async () => {
    const base = { phone: '868 555 0142' };
    const none = await h.call('POST', '/v1/auth/otp/request', { body: { ...base, consent: false } });
    expect(none.status).toBe(400);
    expect(none.body.error.code).toBe('CONSENT_REQUIRED');
    const old = await h.call('POST', '/v1/auth/otp/request', { body: { ...base, consent: true, noticeVersion: 'privacy-notice-2025-0' } });
    expect(old.status).toBe(409);
    expect(old.body.error.code).toBe('NOTICE_VERSION_MISMATCH');
    const ok = await h.call('POST', '/v1/auth/otp/request', { body: { ...base, consent: true, noticeVersion: NOTICE_VERSION } });
    expect(ok.status).toBe(200);
    const row = await h.ctx.db.query<any>('SELECT notice_version FROM consents ORDER BY accepted_at DESC LIMIT 1');
    expect(row.rows[0].notice_version).toBe(NOTICE_VERSION);
  });
});
