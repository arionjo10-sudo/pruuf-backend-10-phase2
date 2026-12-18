import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeHarness, type Harness } from './helpers/harness.js';
import { SoftAuthenticator } from './helpers/authenticator.js';

let h: Harness;
beforeAll(async () => { h = await makeHarness(); });
afterAll(async () => { await h.close(); });

const regOpts = (token: string) => h.call('POST', '/v1/devices/register/options', { token });
const regVerify = (token: string, response: unknown) => h.call('POST', '/v1/devices/register/verify', { token, body: { response } });
const authOpts = (token: string) => h.call('POST', '/v1/devices/auth/options', { token });
const authVerify = (token: string, response: unknown) => h.call('POST', '/v1/devices/auth/verify', { token, body: { response } });

describe('device binding (WebAuthn)', () => {
  it('classifies a hardware-bound passkey as device_bound and a cloud-synced one as synced_passkey', async () => {
    const a = await h.signIn();
    expect((await h.bindDevice(a.token, new SoftAuthenticator({ synced: false }))).bindingStrength).toBe('device_bound');
    const b = await h.signIn();
    expect((await h.bindDevice(b.token, new SoftAuthenticator({ synced: true }))).bindingStrength).toBe('synced_passkey');
  });

  it('issues a different challenge every time and refuses to reuse one', async () => {
    const { token } = await h.signIn();
    const o1 = await regOpts(token);
    const o2 = await regOpts(token);
    expect(o1.body.challenge).not.toBe(o2.body.challenge);
    const auth = new SoftAuthenticator();
    expect((await regVerify(token, auth.register(o2.body.challenge))).status).toBe(200);
    // Replaying the same response after the challenge is consumed must fail.
    expect((await regVerify(token, auth.register(o2.body.challenge))).body.error.code).toBe('CHALLENGE_EXPIRED');
  });

  it('rejects a registration signed for a different challenge or origin', async () => {
    const { token } = await h.signIn();
    const o = await regOpts(token);
    const wrongChallenge = await regVerify(token, new SoftAuthenticator().register('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'));
    expect(wrongChallenge.status).toBe(400);
    const o2 = await regOpts(token);
    const wrongOrigin = await regVerify(token, new SoftAuthenticator().register(o2.body.challenge, { origin: 'https://evil.example' }));
    expect(wrongOrigin.body.error.code).toBe('DEVICE_REGISTRATION_FAILED');
    expect(o.status).toBe(200);
  });

  it('rejects a passkey made for another relying-party domain', async () => {
    const { token } = await h.signIn();
    const o = await regOpts(token);
    const r = await regVerify(token, new SoftAuthenticator({ rpId: 'phishing.example' }).register(o.body.challenge));
    expect(r.body.error.code).toBe('DEVICE_REGISTRATION_FAILED');
  });

  it('refuses to start ID verification before a device is bound', async () => {
    const { token } = await h.signIn();
    const r = await h.call('POST', '/v1/verification/start', { token, body: { documentType: 'national_id' } });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('DEVICE_REQUIRED');
  });

  it('requires a fresh device check to start, and clears after signing in with the device', async () => {
    const { token } = await h.signIn();
    const { auth } = await h.bindDevice(token);
    h.clock.advance(31 * 60 * 1000);
    const stale = await h.call('POST', '/v1/verification/start', { token, body: { documentType: 'national_id' } });
    expect(stale.body.error.code).toBe('STEP_UP_REQUIRED');
    await h.deviceLogin(token, auth);
    const ok = await h.call('POST', '/v1/verification/start', { token, body: { documentType: 'national_id' } });
    expect(ok.status).toBe(200);
  });

  it('lets a returning user (new phone session) prove the device, then continue', async () => {
    const first = await h.signIn('868 555 4001');
    const { auth } = await h.bindDevice(first.token);
    const again = await h.signIn('868 555 4001');
    expect((await h.call('POST', '/v1/verification/start', { token: again.token, body: { documentType: 'national_id' } })).body.error.code).toBe('DEVICE_REQUIRED');
    await h.deviceLogin(again.token, auth);
    expect((await h.call('POST', '/v1/verification/start', { token: again.token, body: { documentType: 'national_id' } })).status).toBe(200);
  });

  it('blocks adding a second device without proving the first (account takeover guard)', async () => {
    const first = await h.signIn('868 555 4002');
    const { auth } = await h.bindDevice(first.token);
    const attacker = await h.signIn('868 555 4002'); // same phone, e.g. SIM swap, no device proof
    const blocked = await regOpts(attacker.token);
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('STEP_UP_REQUIRED');
    await h.deviceLogin(attacker.token, auth);
    const allowed = await regOpts(attacker.token);
    expect(allowed.status).toBe(200);
    expect(allowed.body.excludeCredentials).toHaveLength(1);
  });

  it('accepts a normal sign-in and increments the stored counter', async () => {
    const { token, userId } = await h.signIn();
    const { auth } = await h.bindDevice(token);
    await h.deviceLogin(token, auth);
    await h.deviceLogin(token, auth);
    const row = (await h.ctx.db.query<any>('SELECT counter FROM devices WHERE user_id = $1', [userId])).rows[0];
    expect(Number(row.counter)).toBe(2);
  });

  it('revokes a device whose counter goes backwards (cloned authenticator) and audits it', async () => {
    const { token, userId } = await h.signIn();
    const { auth } = await h.bindDevice(token);
    await h.deviceLogin(token, auth);
    await h.deviceLogin(token, auth);
    await h.deviceLogin(token, auth); // counter now 3
    const o = await authOpts(token);
    const r = await authVerify(token, auth.assert(o.body.challenge, { counter: 2 }));
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('DEVICE_REVOKED');
    const dev = (await h.ctx.db.query<any>('SELECT status FROM devices WHERE user_id = $1', [userId])).rows[0];
    expect(dev.status).toBe('REVOKED');
    const logged = (await h.ctx.db.query<any>("SELECT 1 FROM audit_log WHERE action = 'device.counter_regression'")).rowCount;
    expect(logged).toBeGreaterThan(0);
    expect((await authOpts(token)).body.error.code).toBe('NO_DEVICE');
  });

  it('rejects a tampered signature', async () => {
    const { token } = await h.signIn();
    const { auth } = await h.bindDevice(token);
    const o = await authOpts(token);
    const a = auth.assert(o.body.challenge);
    const sig = Buffer.from(a.response.signature, 'base64url');
    sig[sig.length - 1] ^= 0xff;
    const r = await authVerify(token, { ...a, response: { ...a.response, signature: sig.toString('base64url') } });
    expect(r.body.error.code).toBe('DEVICE_AUTH_FAILED');
  });

  it('does not accept another user’s credential, and does not let it be registered twice', async () => {
    const a = await h.signIn();
    const devA = await h.bindDevice(a.token);
    const b = await h.signIn();
    await h.bindDevice(b.token);
    const o = await authOpts(b.token);
    const r = await authVerify(b.token, devA.auth.assert(o.body.challenge));
    expect(r.body.error.code).toBe('UNKNOWN_DEVICE');

    const c = await h.signIn();
    const oc = await regOpts(c.token);
    const dup = await regVerify(c.token, devA.auth.register(oc.body.challenge));
    expect(dup.body.error.code).toBe('DEVICE_ALREADY_REGISTERED');
  });

  it('keeps the WebAuthn user name opaque (no phone number leaks to the authenticator)', async () => {
    const { token, userId } = await h.signIn('868 555 4010');
    const o = await regOpts(token);
    expect(o.body.user.name).toBe(userId);
    expect(JSON.stringify(o.body)).not.toContain('5554010');
  });
});

describe('strict single-device binding policy', () => {
  it('fails a verification that used a synced passkey when REQUIRE_SINGLE_DEVICE_BINDING is on', async () => {
    const strict = await makeHarness({ REQUIRE_SINGLE_DEVICE_BINDING: 'true' });
    try {
      const { token } = await strict.signIn();
      await strict.bindDevice(token, new SoftAuthenticator({ synced: true }));
      const { final } = await strict.runVerification(token);
      expect(final.status.state).toBe('FAILED');
      expect(final.status.message).toMatch(/passkey stored on this device/i);
    } finally {
      await strict.close();
    }
  });
});
