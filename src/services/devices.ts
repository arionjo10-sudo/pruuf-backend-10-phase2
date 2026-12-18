import { randomUUID } from 'node:crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { Ctx } from '../context.js';
import { audit, emit } from '../lib/audit.js';
import { badRequest, forbidden } from '../lib/errors.js';
import type { UserSession } from './sessions.js';

type Strength = 'device_bound' | 'synced_passkey';

const b64u = {
  enc: (u: Uint8Array) => Buffer.from(u).toString('base64url'),
  dec: (s: string) => new Uint8Array(Buffer.from(s, 'base64url')),
};

async function activeDevices(ctx: Ctx, userId: string) {
  const { rows } = await ctx.db.query<any>("SELECT * FROM devices WHERE user_id = $1 AND status = 'ACTIVE' ORDER BY created_at", [userId]);
  return rows;
}

const fresh = (ctx: Ctx, s: UserSession) =>
  !!s.deviceAuthenticatedAt && ctx.now().getTime() - s.deviceAuthenticatedAt.getTime() <= ctx.cfg.DEVICE_AUTH_FRESH_SEC * 1000;

export async function registrationOptions(ctx: Ctx, s: UserSession) {
  const existing = await activeDevices(ctx, s.userId);
  // Adding a second device is a takeover route, so the person must prove they hold a current one first.
  if (existing.length && !fresh(ctx, s)) throw forbidden('STEP_UP_REQUIRED', 'Confirm with your existing device before adding another.');

  const u = (await ctx.db.query<{ webauthn_handle: string }>('SELECT webauthn_handle FROM users WHERE id = $1', [s.userId])).rows[0]!;
  const opts = await generateRegistrationOptions({
    rpName: ctx.cfg.RP_NAME,
    rpID: ctx.cfg.RP_ID,
    userName: s.userId, // opaque on purpose, not the phone number
    userDisplayName: 'PRUUF account',
    userID: new Uint8Array(Buffer.from(u.webauthn_handle, 'utf8')),
    attestationType: 'none',
    excludeCredentials: existing.map((d) => ({ id: d.credential_id })),
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
  });
  await ctx.kv.set(`wa:reg:${s.tokenHash}`, opts.challenge, 300);
  return opts;
}

export async function verifyRegistration(ctx: Ctx, s: UserSession, response: RegistrationResponseJSON) {
  const challenge = await ctx.kv.take(`wa:reg:${s.tokenHash}`);
  if (!challenge) throw badRequest('CHALLENGE_EXPIRED', 'Start device setup again.');
  let v;
  try {
    v = await verifyRegistrationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: ctx.cfg.allowedOrigins,
      expectedRPID: ctx.cfg.RP_ID,
      requireUserVerification: true,
    });
  } catch {
    await audit(ctx.db, { actorType: 'user', actorId: s.userId, action: 'device.bind_failed', subjectType: 'user', subjectId: s.userId });
    throw badRequest('DEVICE_REGISTRATION_FAILED', 'We could not set up this device.');
  }
  if (!v.verified || !v.registrationInfo) throw badRequest('DEVICE_REGISTRATION_FAILED', 'We could not set up this device.');

  const info = v.registrationInfo;
  // A passkey that syncs through a cloud account is weaker evidence of "this phone" than a hardware-bound one.
  const strength: Strength = info.credentialDeviceType === 'singleDevice' ? 'device_bound' : 'synced_passkey';
  const id = randomUUID();
  try {
    await ctx.db.tx(async (t) => {
      await t.query(
        'INSERT INTO devices (id, user_id, credential_id, public_key, counter, transports, backup_eligible, backed_up, aaguid, binding_strength, last_used_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11)',
        [
          id,
          s.userId,
          info.credential.id,
          b64u.enc(info.credential.publicKey),
          info.credential.counter,
          JSON.stringify(info.credential.transports ?? []),
          info.credentialDeviceType === 'multiDevice',
          info.credentialBackedUp,
          info.aaguid ?? null,
          strength,
          ctx.now(),
        ],
      );
      await t.query('UPDATE user_sessions SET device_id = $2, device_authenticated_at = $3 WHERE token_hash = $1', [s.tokenHash, id, ctx.now()]);
      await audit(t, { actorType: 'user', actorId: s.userId, action: 'device.bound', subjectType: 'device', subjectId: id, detail: { strength } });
      await emit(t, 'device.bound', s.userId, { deviceId: id, strength });
    });
  } catch (e: any) {
    if (String(e?.message ?? e).includes('credential_id')) throw badRequest('DEVICE_ALREADY_REGISTERED', 'This passkey is already registered.');
    throw e;
  }
  return { deviceId: id, bindingStrength: strength };
}

export async function authenticationOptions(ctx: Ctx, s: UserSession) {
  const devs = await activeDevices(ctx, s.userId);
  if (!devs.length) throw badRequest('NO_DEVICE', 'No device is set up for this account.');
  const opts = await generateAuthenticationOptions({
    rpID: ctx.cfg.RP_ID,
    userVerification: 'required',
    allowCredentials: devs.map((d) => ({ id: d.credential_id, transports: d.transports })),
  });
  await ctx.kv.set(`wa:auth:${s.tokenHash}`, opts.challenge, 300);
  return opts;
}

export async function verifyAuthentication(ctx: Ctx, s: UserSession, response: AuthenticationResponseJSON) {
  const challenge = await ctx.kv.take(`wa:auth:${s.tokenHash}`);
  if (!challenge) throw badRequest('CHALLENGE_EXPIRED', 'Start device sign-in again.');
  const row = (await ctx.db.query<any>("SELECT * FROM devices WHERE credential_id = $1 AND user_id = $2 AND status = 'ACTIVE'", [response.id, s.userId])).rows[0];
  if (!row) throw badRequest('UNKNOWN_DEVICE', 'This device is not registered to your account.');

  let v;
  try {
    v = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: ctx.cfg.allowedOrigins,
      expectedRPID: ctx.cfg.RP_ID,
      requireUserVerification: true,
      // Counter 0 here on purpose: the library would throw on a regression before we can revoke. We enforce it below,
      // after the signature is proven valid, so only someone holding the key can trigger a revocation.
      credential: { id: row.credential_id, publicKey: b64u.dec(row.public_key), counter: 0, transports: row.transports },
    });
  } catch {
    await audit(ctx.db, { actorType: 'user', actorId: s.userId, action: 'device.auth_failed', subjectType: 'device', subjectId: row.id });
    throw badRequest('DEVICE_AUTH_FAILED', 'We could not confirm this device.');
  }
  if (!v.verified) throw badRequest('DEVICE_AUTH_FAILED', 'We could not confirm this device.');

  const newCounter = v.authenticationInfo.newCounter;
  // A counter that fails to advance, once it has started counting, means a cloned authenticator.
  // Authenticators that never count (always 0, common for synced passkeys) are fine.
  if (Number(row.counter) > 0 && newCounter <= Number(row.counter)) {
    await ctx.db.query("UPDATE devices SET status = 'REVOKED' WHERE id = $1", [row.id]);
    await audit(ctx.db, { actorType: 'system', action: 'device.counter_regression', subjectType: 'device', subjectId: row.id, detail: { stored: Number(row.counter), received: newCounter } });
    throw forbidden('DEVICE_REVOKED', 'This device was disabled for your safety. Contact support.');
  }
  await ctx.db.tx(async (t) => {
    await t.query('UPDATE devices SET counter = $2, last_used_at = $3 WHERE id = $1', [row.id, newCounter, ctx.now()]);
    await t.query('UPDATE user_sessions SET device_id = $2, device_authenticated_at = $3 WHERE token_hash = $1', [s.tokenHash, row.id, ctx.now()]);
    await audit(t, { actorType: 'user', actorId: s.userId, action: 'device.authenticated', subjectType: 'device', subjectId: row.id });
  });
  return { deviceId: row.id as string, bindingStrength: row.binding_strength as Strength };
}

export async function listDevices(ctx: Ctx, userId: string) {
  const rows = await activeDevices(ctx, userId);
  return rows.map((d) => ({ id: d.id, bindingStrength: d.binding_strength as Strength, createdAt: d.created_at, lastUsedAt: d.last_used_at }));
}
