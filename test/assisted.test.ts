import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeHarness, type Harness } from './helpers/harness.js';

let h: Harness;
beforeAll(async () => { h = await makeHarness({ IDV_ATTEMPTS_PER_DAY: '20' }); });
afterAll(async () => h.close());

let seq = 7000;
/** Sign in on a branch device with a staff code: the person still gets and types the code from their own phone. */
async function assistedSignIn(assistCode: string) {
  const phone = `868 555 ${seq++}`;
  const e164 = `+1868555${String(seq - 1)}`;
  const r = await h.call('POST', '/v1/auth/otp/request', { body: { phone, consent: true } });
  const code = h.sms.codeFor(e164)!;
  return h.call('POST', '/v1/auth/otp/verify', { body: { challengeId: r.body.challengeId, code, assistCode } });
}

describe('assisted verification', () => {
  it('staff get a single-use code; the app can show who is helping; a bad code is refused before the text code is used', async () => {
    const rev = await h.adminLogin('reviewer');
    const c = await h.call('POST', '/admin/v1/assist', { token: rev.token });
    expect(c.status).toBe(200);
    expect(c.body.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const peek = await h.call('GET', `/v1/assist/${c.body.code}`);
    expect(peek.body.staffName).toBeTruthy();
    expect((await h.call('GET', '/v1/assist/ZZZZ-ZZZZ')).body.error.code).toBe('ASSIST_CODE_INVALID');

    const v = await assistedSignIn(c.body.code.toLowerCase());
    expect(v.status).toBe(200);
    expect(v.body.assisted).toBe(true);
    const again = await assistedSignIn(c.body.code);
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('ASSIST_CODE_INVALID');
  });

  it('an assisted person verifies without a passkey, at the "assisted" level, and the record names the helper', async () => {
    const rev = await h.adminLogin('reviewer');
    const { code } = (await h.call('POST', '/admin/v1/assist', { token: rev.token })).body;
    const v = await assistedSignIn(code);
    const token = v.body.sessionToken;
    const me = await h.call('GET', '/v1/me', { token });
    expect(me.body.assisted.staffName).toBeTruthy();
    expect(me.body.devices).toEqual([]);
    const { final } = await h.runVerification(token);
    expect(final.status.state).toBe('VERIFIED');
    expect(final.status.assuranceLevel).toBe('assisted');
    const list = await h.call('GET', '/admin/v1/assisted', { token: rev.token });
    expect(list.body.items.some((i: any) => i.userId === v.body.userId && i.status === 'VERIFIED')).toBe(true);
  });

  it('hard controls still apply, and the helper cannot decide the case they helped with', async () => {
    const rev = await h.adminLogin('reviewer');
    const { code } = (await h.call('POST', '/admin/v1/assist', { token: rev.token })).body;
    const v = await assistedSignIn(code);
    const token = v.body.sessionToken;
    const { final } = await h.runVerification(token, { scenario: 'face_reject' });
    expect(final.status.state).toBe('FAILED');

    const fl = await h.call('GET', '/admin/v1/failures', { token: rev.token });
    expect(fl.body.items.find((i: any) => i.userId === v.body.userId).assistedBy).toBeTruthy();

    await h.call('POST', '/v1/verification/appeal', { token, body: { note: 'helped at the branch' } });
    const ap = (await h.call('GET', '/admin/v1/appeals', { token: rev.token })).body.appeals.find((x: any) => x.userId === v.body.userId);
    const own = await h.call('POST', `/admin/v1/appeals/${ap.id}/resolve`, { token: rev.token, body: { decision: 'uphold', reasonCode: 'MISMATCH_CONFIRMED', note: 'I helped this person myself' } });
    expect(own.status).toBe(403);
    expect(own.body.error.code).toBe('OWN_ASSISTED_CASE');
    const adm = await h.adminLogin('admin');
    const other = await h.call('POST', `/admin/v1/appeals/${ap.id}/resolve`, { token: adm.token, body: { decision: 'uphold', reasonCode: 'MISMATCH_CONFIRMED', note: 'Second person checked it.' } });
    expect(other.status).toBe(200);
  });

  it('an ordinary session still needs a passkey to start', async () => {
    const { token } = await h.signIn();
    const s = await h.call('POST', '/v1/verification/start', { token, body: { documentType: 'national_id', test: { scenario: 'pass' } } });
    expect(s.status).toBe(403);
    expect(s.body.error.code).toBe('DEVICE_REQUIRED');
  });
});
