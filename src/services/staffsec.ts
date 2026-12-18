import { randomBytes, randomUUID } from 'node:crypto';
import type { Ctx } from '../context.js';
import { audit } from '../lib/audit.js';
import { randomToken, sha256Hex } from '../lib/crypto.js';
import { badRequest, conflict, forbidden, notFound, tooMany, unauthorized } from '../lib/errors.js';
import { hit } from '../lib/kv.js';
import { checkPasswordPolicy } from '../lib/password.js';
import { newTotpSecret, otpauthUri, verifyTotp } from '../lib/totp.js';
import { checkPassword, hashPassword, openAdminSession, revokeAdminSessions, type AdminSession, type Role } from './admin.js';

const RESET_MIN = 30;
const RESET_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const resetCode = () => Array.from(randomBytes(12), (b) => RESET_ALPHABET[b % RESET_ALPHABET.length]).join('').replace(/(.{4})(?=.)/g, '$1-');

export async function logout(ctx: Ctx, a: AdminSession) {
  await ctx.db.query('UPDATE admin_sessions SET revoked_at = $2 WHERE token_hash = $1', [a.tokenHash, ctx.now()]);
  await audit(ctx.db, { actorType: 'admin', actorId: a.adminId, action: 'admin.logout', subjectType: 'admin', subjectId: a.adminId });
  return { ok: true };
}

export async function whoAmI(ctx: Ctx, a: AdminSession) {
  const r = (await ctx.db.query<any>('SELECT name, email, role, mfa_enabled_at, password_changed_at FROM admin_users WHERE id = $1', [a.adminId])).rows[0];
  const s = (await ctx.db.query<any>('SELECT mfa_ok FROM admin_sessions WHERE token_hash = $1', [a.tokenHash])).rows[0];
  return { id: a.adminId, name: r.name, email: r.email, role: r.role, mfaEnabled: !!r.mfa_enabled_at, mfaRequired: ctx.cfg.ADMIN_MFA_REQUIRED, mfaSetupRequired: !s?.mfa_ok, passwordChangedAt: r.password_changed_at, mfaAvailable: true };
}

export async function changePassword(ctx: Ctx, a: AdminSession, current: string, next: string) {
  const row = (await ctx.db.query<any>('SELECT password_hash, email FROM admin_users WHERE id = $1', [a.adminId])).rows[0];
  // A stolen session alone must not be enough to take over the account, so the current password is asked again.
  const byAcct = await hit(ctx.kv, `rl:pwchange:${a.adminId}`, 10, 900);
  if (!byAcct.allowed) throw tooMany('RATE_LIMITED', 'Too many attempts. Try again later.', byAcct.retryAfter);
  if (!(await checkPassword(current, row.password_hash))) throw unauthorized('Your current password is not correct.');
  if (current === next) throw badRequest('WEAK_PASSWORD', 'Choose a password you have not used just now.');
  checkPasswordPolicy(next, row.email);
  await ctx.db.query('UPDATE admin_users SET password_hash = $2, password_changed_at = $3 WHERE id = $1', [a.adminId, await hashPassword(next), ctx.now()]);
  await revokeAdminSessions(ctx, a.adminId, a.tokenHash); // every other device is signed out
  await audit(ctx.db, { actorType: 'admin', actorId: a.adminId, action: 'admin.password_changed', subjectType: 'admin', subjectId: a.adminId });
  return { ok: true };
}

// ---- authenticator app (TOTP)

export async function startMfa(ctx: Ctx, a: AdminSession) {
  const r = (await ctx.db.query<any>('SELECT email, mfa_enabled_at FROM admin_users WHERE id = $1', [a.adminId])).rows[0];
  if (r.mfa_enabled_at) throw conflict('MFA_ALREADY_ON', 'An authenticator app is already set up.');
  const secret = newTotpSecret();
  await ctx.db.query('UPDATE admin_users SET mfa_secret_enc = $2 WHERE id = $1', [a.adminId, ctx.keys.encrypt(secret, `mfa:${a.adminId}`)]);
  return { secret, otpauthUri: otpauthUri(secret, r.email) };
}

async function checkCode(ctx: Ctx, adminId: string, code: string): Promise<boolean> {
  const r = (await ctx.db.query<any>('SELECT mfa_secret_enc, mfa_last_step FROM admin_users WHERE id = $1', [adminId])).rows[0];
  if (!r?.mfa_secret_enc) return false;
  const secret = ctx.keys.decrypt(r.mfa_secret_enc, `mfa:${adminId}`).toString('utf8');
  const step = verifyTotp(secret, code, ctx.now().getTime());
  if (step === null) return false;
  // A code works once: replaying the same step (for example a shoulder-surfed code) is refused.
  const res = await ctx.db.query('UPDATE admin_users SET mfa_last_step = $2 WHERE id = $1 AND (mfa_last_step IS NULL OR mfa_last_step < $2)', [adminId, step]);
  return (res.rowCount ?? 0) > 0;
}

export async function confirmMfa(ctx: Ctx, a: AdminSession, code: string) {
  const lim = await hit(ctx.kv, `rl:mfaconfirm:${a.adminId}`, 8, 900);
  if (!lim.allowed) throw tooMany('RATE_LIMITED', 'Too many attempts. Try again later.', lim.retryAfter);
  const r = (await ctx.db.query<any>('SELECT mfa_enabled_at, mfa_secret_enc FROM admin_users WHERE id = $1', [a.adminId])).rows[0];
  if (r.mfa_enabled_at) throw conflict('MFA_ALREADY_ON', 'An authenticator app is already set up.');
  if (!r.mfa_secret_enc) throw badRequest('MFA_NOT_STARTED', 'Start setup first.');
  if (!(await checkCode(ctx, a.adminId, code))) throw badRequest('MFA_CODE_WRONG', 'That code is not right. Check the app and try the next one.');
  await ctx.db.query('UPDATE admin_users SET mfa_enabled_at = $2 WHERE id = $1', [a.adminId, ctx.now()]);
  await ctx.db.query('UPDATE admin_sessions SET mfa_ok = true WHERE token_hash = $1', [a.tokenHash]);
  await revokeAdminSessions(ctx, a.adminId, a.tokenHash);
  await audit(ctx.db, { actorType: 'admin', actorId: a.adminId, action: 'admin.mfa_enabled', subjectType: 'admin', subjectId: a.adminId });
  return { ok: true };
}

export async function loginMfa(ctx: Ctx, challenge: string, code: string, ip: string) {
  const key = `adminmfa:${sha256Hex(challenge)}`;
  const byIp = await hit(ctx.kv, `rl:adminmfa:ip:${ip}`, 30, 900);
  if (!byIp.allowed) throw tooMany('RATE_LIMITED', 'Too many attempts. Try again later.', byIp.retryAfter);
  const adminId = await ctx.kv.get(key);
  if (!adminId) throw unauthorized('That sign-in step expired. Start again.');
  const tries = await ctx.kv.incr(`adminmfa:tries:${sha256Hex(challenge)}`, 300);
  if (tries > 5) { await ctx.kv.del(key); throw unauthorized('Too many wrong codes. Start again.'); }
  if (!(await checkCode(ctx, adminId, code))) {
    await audit(ctx.db, { actorType: 'admin', actorId: adminId, action: 'admin.mfa_failed', subjectType: 'admin', subjectId: adminId });
    throw unauthorized('That code is not right.');
  }
  await ctx.kv.del(key);
  const a = (await ctx.db.query<any>('SELECT id, name, email, role, disabled_at FROM admin_users WHERE id = $1', [adminId])).rows[0];
  if (!a || a.disabled_at) throw unauthorized();
  const token = await openAdminSession(ctx, adminId, true);
  await audit(ctx.db, { actorType: 'admin', actorId: adminId, action: 'admin.login', subjectType: 'admin', subjectId: adminId, detail: { mfa: true } });
  return { token, admin: { id: a.id as string, name: a.name as string, email: a.email as string, role: a.role as Role } };
}

// ---- staff management and password reset (no public "forgot password": an administrator issues a one-time code)

export async function listStaff(ctx: Ctx) {
  const { rows } = await ctx.db.query<any>('SELECT id, name, email, role, disabled_at, mfa_enabled_at, locked_until, created_at FROM admin_users ORDER BY created_at');
  return { staff: rows.map((r) => ({ id: r.id, name: r.name, email: r.email, role: r.role, disabled: !!r.disabled_at, mfaEnabled: !!r.mfa_enabled_at, locked: !!r.locked_until && new Date(r.locked_until) > ctx.now() })) };
}

export async function createResetCode(ctx: Ctx, a: AdminSession, targetId: string) {
  if (targetId === a.adminId) throw forbidden('OWN_ACCOUNT', 'Use "Change password" for your own account. Another administrator resets yours if you are locked out.');
  const t = (await ctx.db.query<any>('SELECT id, email, disabled_at FROM admin_users WHERE id = $1', [targetId])).rows[0];
  if (!t || t.disabled_at) throw notFound('Staff member not found');
  const code = resetCode();
  await ctx.db.query('UPDATE admin_resets SET used_at = $2 WHERE admin_id = $1 AND used_at IS NULL', [targetId, ctx.now()]); // one live code per person
  const expires = new Date(ctx.now().getTime() + RESET_MIN * 60_000);
  await ctx.db.query('INSERT INTO admin_resets (id, admin_id, code_hash, created_by, expires_at) VALUES ($1,$2,$3,$4,$5)', [randomUUID(), targetId, sha256Hex(code.replace(/-/g, '')), a.adminId, expires]);
  await audit(ctx.db, { actorType: 'admin', actorId: a.adminId, action: 'admin.reset_code_issued', subjectType: 'admin', subjectId: targetId });
  return { code, email: t.email as string, expiresAt: expires };
}

/** The same answer for every failure, so the form cannot be used to find out which emails are staff. */
const BAD_RESET = () => badRequest('RESET_INVALID', 'That reset code is not valid, or it has expired.');

export async function useResetCode(ctx: Ctx, email: string, code: string, newPassword: string, ip: string) {
  const byIp = await hit(ctx.kv, `rl:adminreset:ip:${ip}`, 10, 900);
  if (!byIp.allowed) throw tooMany('RATE_LIMITED', 'Too many attempts. Try again later.', byIp.retryAfter);
  const byEmail = await hit(ctx.kv, `rl:adminreset:em:${sha256Hex(email.toLowerCase())}`, 5, 900);
  if (!byEmail.allowed) throw tooMany('RATE_LIMITED', 'Too many attempts. Try again later.', byEmail.retryAfter);
  const a = (await ctx.db.query<any>('SELECT id, email, disabled_at FROM admin_users WHERE email = $1', [email.toLowerCase()])).rows[0];
  const clean = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const row = a && !a.disabled_at
    ? (await ctx.db.query<any>('SELECT id FROM admin_resets WHERE admin_id = $1 AND code_hash = $2 AND used_at IS NULL AND expires_at > $3', [a.id, sha256Hex(clean), ctx.now()])).rows[0]
    : undefined;
  if (!row) throw BAD_RESET();
  checkPasswordPolicy(newPassword, a.email);
  const claimed = await ctx.db.query('UPDATE admin_resets SET used_at = $2 WHERE id = $1 AND used_at IS NULL', [row.id, ctx.now()]);
  if (!claimed.rowCount) throw BAD_RESET(); // two people racing for the same code: only one wins
  await ctx.db.query('UPDATE admin_users SET password_hash = $2, password_changed_at = $3, failed_attempts = 0, locked_until = NULL WHERE id = $1', [a.id, await hashPassword(newPassword), ctx.now()]);
  await revokeAdminSessions(ctx, a.id); // whoever held the old password is signed out everywhere
  await audit(ctx.db, { actorType: 'admin', actorId: a.id, action: 'admin.password_reset', subjectType: 'admin', subjectId: a.id });
  return { ok: true };
}

/** Lost phone: an administrator clears the authenticator, the person signs in and sets up a new one. */
export async function resetMfa(ctx: Ctx, a: AdminSession, targetId: string) {
  if (targetId === a.adminId) throw forbidden('OWN_ACCOUNT', 'Ask another administrator to reset your authenticator.');
  const t = (await ctx.db.query('UPDATE admin_users SET mfa_secret_enc = NULL, mfa_enabled_at = NULL, mfa_last_step = NULL WHERE id = $1', [targetId]));
  if (!t.rowCount) throw notFound('Staff member not found');
  await revokeAdminSessions(ctx, targetId);
  await audit(ctx.db, { actorType: 'admin', actorId: a.adminId, action: 'admin.mfa_reset', subjectType: 'admin', subjectId: targetId });
  return { ok: true };
}

export async function disableStaff(ctx: Ctx, a: AdminSession, targetId: string, disabled: boolean) {
  if (targetId === a.adminId) throw forbidden('OWN_ACCOUNT', 'You cannot disable your own account.');
  const t = await ctx.db.query('UPDATE admin_users SET disabled_at = $2 WHERE id = $1', [targetId, disabled ? ctx.now() : null]);
  if (!t.rowCount) throw notFound('Staff member not found');
  if (disabled) await revokeAdminSessions(ctx, targetId);
  await audit(ctx.db, { actorType: 'admin', actorId: a.adminId, action: disabled ? 'admin.staff_disabled' : 'admin.staff_enabled', subjectType: 'admin', subjectId: targetId });
  return { ok: true };
}
