import { randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Ctx } from '../context.js';
import { audit } from '../lib/audit.js';
import { randomToken, sha256Hex } from '../lib/crypto.js';
import { badRequest, conflict, forbidden, notFound, tooMany, unauthorized } from '../lib/errors.js';
import { checkPasswordPolicy } from '../lib/password.js';
import { hit } from '../lib/kv.js';
import { openAlertCount, raiseAlert } from './alerts.js';
import { transition } from './verification.js';
import { appealStats } from './appeals.js';
import { blockDocument, scheduleEvidenceDeletion } from './idv.js';
import { assuranceFor, riskScore, severityFor, STAFF_EXPLANATIONS } from '../domain/policy.js';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
export type Role = 'reviewer' | 'admin' | 'auditor';
export interface AdminSession {
  /** Hash of this session's bearer token. */
  tokenHash: string;
  adminId: string;
  email: string;
  role: Role;
}

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64url')}$${(await scrypt(pw, salt, 64)).toString('base64url')}`;
}
export async function checkPassword(pw: string, stored: string): Promise<boolean> {
  const [, s, h] = stored.split('$');
  if (!s || !h) return false;
  const got = await scrypt(pw, Buffer.from(s, 'base64url'), 64);
  const want = Buffer.from(h, 'base64url');
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function createAdmin(ctx: Ctx, i: { email: string; name: string; role: Role; password: string }) {
  checkPasswordPolicy(i.password, i.email);
  const id = randomUUID();
  await ctx.db.query('INSERT INTO admin_users (id, email, name, role, password_hash) VALUES ($1,$2,$3,$4,$5)', [id, i.email.toLowerCase(), i.name, i.role, await hashPassword(i.password)]);
  await audit(ctx.db, { actorType: 'system', action: 'admin.created', subjectType: 'admin', subjectId: id, detail: { role: i.role } });
  return id;
}

const MAX_FAILS = 5;
const LOCK_MIN = 15;
const ADMIN_SESSION_HOURS = 8;
const DUMMY_HASH = 'scrypt$AAAAAAAAAAAAAAAAAAAAAA$' + 'A'.repeat(86);

/** Opens a staff session. Old sessions beyond the cap are revoked so a stolen token cannot pile up unnoticed. */
export async function openAdminSession(ctx: Ctx, adminId: string, mfaOk: boolean) {
  const token = randomToken(32);
  const now = ctx.now();
  await ctx.db.query('INSERT INTO admin_sessions (token_hash, admin_id, expires_at, last_seen_at, mfa_ok) VALUES ($1,$2,$3,$4,$5)', [sha256Hex(token), adminId, new Date(now.getTime() + ADMIN_SESSION_HOURS * 3_600_000), now, mfaOk]);
  await ctx.db.query(
    `UPDATE admin_sessions SET revoked_at = $3 WHERE admin_id = $1 AND revoked_at IS NULL AND token_hash NOT IN
       (SELECT token_hash FROM admin_sessions WHERE admin_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC, token_hash LIMIT $2)`,
    [adminId, ctx.cfg.ADMIN_MAX_SESSIONS, now],
  );
  return token;
}

export async function revokeAdminSessions(ctx: Ctx, adminId: string, exceptTokenHash?: string) {
  await ctx.db.query('UPDATE admin_sessions SET revoked_at = $2 WHERE admin_id = $1 AND revoked_at IS NULL AND ($3::text IS NULL OR token_hash <> $3)', [adminId, ctx.now(), exceptTokenHash ?? null]);
}

/**
 * Step one of sign-in. With an authenticator app set up, no session exists until step two (a code) passes.
 * Attempts are limited per address and per email, on top of the per-account lock, so one address cannot guess across accounts.
 */
export async function adminLogin(ctx: Ctx, email: string, password: string, ip = 'unknown') {
  const byIp = await hit(ctx.kv, `rl:adminlogin:ip:${ip}`, ctx.cfg.ADMIN_LOGIN_IP_PER_15MIN, 900);
  if (!byIp.allowed) throw tooMany('RATE_LIMITED', 'Too many sign-in attempts. Try again later.', byIp.retryAfter);
  const byEmail = await hit(ctx.kv, `rl:adminlogin:em:${sha256Hex(`${ip}|${email.toLowerCase()}`)}`, ctx.cfg.ADMIN_LOGIN_PER_EMAIL_15MIN, 900);
  if (!byEmail.allowed) throw tooMany('RATE_LIMITED', 'Too many sign-in attempts. Try again later.', byEmail.retryAfter);
  const a = (await ctx.db.query<any>('SELECT * FROM admin_users WHERE email = $1', [email.toLowerCase()])).rows[0];
  // Failures are counted per account AND per address, so a stranger typing wrong passwords locks themselves out
  // of that account, not the real staff member signing in from their usual address.
  const addr = sha256Hex(ip).slice(0, 16);
  const epoch = a?.password_changed_at ? new Date(a.password_changed_at).getTime() : 0; // a new password starts a clean slate
  const pairLock = a ? await ctx.kv.ttl(`adminlock:${a.id}:${addr}:${epoch}`) : 0;
  if (pairLock > 0) throw tooMany('ACCOUNT_LOCKED', 'Too many attempts. Try again later.', pairLock);
  const known = a ? (await ctx.kv.get(`adminknown:${a.id}:${addr}`)) !== null : false;
  if (a?.locked_until && new Date(a.locked_until) > ctx.now() && !known) throw tooMany('ACCOUNT_LOCKED', 'Too many attempts. Try again later.', Math.ceil((new Date(a.locked_until).getTime() - ctx.now().getTime()) / 1000));
  // Hash even for unknown emails so response time does not reveal which accounts exist.
  const ok = await checkPassword(password, a?.password_hash ?? DUMMY_HASH);
  if (!a || a.disabled_at || !ok) {
    if (a) {
      const fails = await ctx.kv.incr(`adminfail:${a.id}:${addr}:${epoch}`, 900);
      if (fails >= MAX_FAILS) { await ctx.kv.set(`adminlock:${a.id}:${addr}:${epoch}`, '1', LOCK_MIN * 60); await ctx.kv.del(`adminfail:${a.id}:${addr}:${epoch}`); }
      // Many addresses guessing at one account: close it to addresses it has not seen, and tell staff.
      const total = await ctx.kv.incr(`adminfail:acct:${a.id}:${epoch}`, 3600);
      if (total >= ctx.cfg.ADMIN_ACCOUNT_FAILS_PER_HOUR) {
        await ctx.db.query('UPDATE admin_users SET locked_until = $2 WHERE id = $1', [a.id, new Date(ctx.now().getTime() + LOCK_MIN * 60_000)]);
        await raiseAlert(ctx, 'staff_password_spray', 'high', a.id, { account: a.email, failedInLastHour: total });
      }
    }
    await audit(ctx.db, { actorType: 'admin', action: 'admin.login_failed', subjectType: 'admin', subjectId: a?.id ?? 'unknown' });
    throw unauthorized('Email or password is incorrect.');
  }
  await ctx.kv.del(`adminfail:${a.id}:${addr}:${epoch}`);
  await ctx.kv.set(`adminknown:${a.id}:${addr}`, '1', 30 * 86_400);
  await ctx.db.query('UPDATE admin_users SET failed_attempts = 0, locked_until = NULL WHERE id = $1', [a.id]);
  const admin = { id: a.id as string, name: a.name as string, email: a.email as string, role: a.role as Role };
  if (a.mfa_enabled_at) {
    const challenge = randomToken(24);
    await ctx.kv.set(`adminmfa:${sha256Hex(challenge)}`, a.id, 300);
    return { mfaRequired: true as const, challenge };
  }
  // No authenticator yet. When the deployment requires one, the session may only be used to set it up.
  const setupRequired = ctx.cfg.ADMIN_MFA_REQUIRED;
  const token = await openAdminSession(ctx, a.id, !setupRequired);
  await audit(ctx.db, { actorType: 'admin', actorId: a.id, action: 'admin.login', subjectType: 'admin', subjectId: a.id, detail: { mfa: false } });
  return { token, admin, ...(setupRequired ? { mfaSetupRequired: true } : {}) };
}

export interface AdminOpts {
  /** Allow a session that has not finished authenticator setup (only the setup routes use this). */
  setup?: boolean;
}

export async function requireAdmin(ctx: Ctx, header: string | undefined, roles: Role[], opts: AdminOpts = {}): Promise<AdminSession> {
  const m = header?.match(/^Bearer ([\w-]{20,})$/);
  if (!m) throw unauthorized();
  const th = sha256Hex(m[1]!);
  const now = ctx.now();
  const r = (
    await ctx.db.query<any>(
      `SELECT a.id, a.email, a.role, s.last_seen_at, s.mfa_ok FROM admin_sessions s JOIN admin_users a ON a.id = s.admin_id
        WHERE s.token_hash = $1 AND s.expires_at > $2 AND s.revoked_at IS NULL AND a.disabled_at IS NULL`,
      [th, now],
    )
  ).rows[0];
  if (!r) throw unauthorized();
  if (now.getTime() - new Date(r.last_seen_at).getTime() > ctx.cfg.ADMIN_IDLE_MIN * 60_000) {
    await ctx.db.query('UPDATE admin_sessions SET revoked_at = $2 WHERE token_hash = $1', [th, now]);
    throw unauthorized('You were signed out after a period of inactivity. Sign in again.');
  }
  if (now.getTime() - new Date(r.last_seen_at).getTime() > 30_000) await ctx.db.query('UPDATE admin_sessions SET last_seen_at = $2 WHERE token_hash = $1', [th, now]);
  if (!r.mfa_ok && !opts.setup) throw forbidden('MFA_SETUP_REQUIRED', 'Set up your authenticator app before using the console.');
  if (!roles.includes(r.role)) throw forbidden('FORBIDDEN', 'Your role cannot do this.');
  return { tokenHash: th, adminId: r.id, email: r.email, role: r.role };
}

/** Review queue. No personal data here, only what is needed to pick the next case. */
export async function listReviews(ctx: Ctx, open = true) {
  const { rows } = await ctx.db.query<any>(
    `SELECT c.id, c.opened_at, c.reason_codes, c.overridable, c.resolved_at, c.resolution, v.user_id
       FROM review_cases c JOIN verifications v ON v.id = c.verification_id
      WHERE ${open ? 'c.resolved_at IS NULL' : 'c.resolved_at IS NOT NULL'} ORDER BY c.opened_at ASC LIMIT 100`,
  );
  return rows.map((r) => ({ id: r.id, userId: r.user_id, openedAt: r.opened_at, reasonCodes: r.reason_codes, overridable: r.overridable, resolvedAt: r.resolved_at, resolution: r.resolution }));
}

/** Full case. Opening it decrypts personal data, so the view itself is written to the audit log. */
export async function reviewDetail(ctx: Ctx, a: AdminSession, caseId: string) {
  const c = (await ctx.db.query<any>('SELECT c.*, v.user_id FROM review_cases c JOIN verifications v ON v.id = c.verification_id WHERE c.id = $1', [caseId])).rows[0];
  if (!c) throw notFound('Case not found');
  const idRow = (await ctx.db.query<any>('SELECT payload_enc FROM identities WHERE verification_id = $1', [c.verification_id])).rows[0];
  const identity = idRow ? ctx.keys.decryptJson<Record<string, unknown>>(idRow.payload_enc, `identity:${c.verification_id}`) : null;
  const checks = (await ctx.db.query<any>('SELECT check_key, outcome, terminal, overridable, reason, detail FROM check_results WHERE verification_id = $1 ORDER BY id', [c.verification_id])).rows;
  const evidence = (await ctx.db.query<any>(
    "SELECT e.id, e.kind, e.mime, e.size_bytes, e.deleted_at FROM evidence e JOIN idv_sessions s ON s.id = e.idv_session_id WHERE s.verification_id = $1 ORDER BY e.created_at",
    [c.verification_id],
  )).rows;
  const duplicate = c.holder_user_id ? await duplicateSideBySide(ctx, c, identity) : null;
  await audit(ctx.db, { actorType: 'admin', actorId: a.adminId, action: 'admin.viewed_case', subjectType: 'review_case', subjectId: caseId, detail: { userId: c.user_id, ...(duplicate ? { comparedWith: c.holder_user_id } : {}) } });
  return { id: c.id, userId: c.user_id, openedAt: c.opened_at, reasonCodes: c.reason_codes, overridable: c.overridable, resolvedAt: c.resolved_at, identity, checks, evidence, duplicate };
}

/** Both accounts that claim one document, so staff can tell a real owner from a thief at a glance. */
async function duplicateSideBySide(ctx: Ctx, c: any, applicantIdentity: Record<string, unknown> | null) {
  const side = async (userId: string, identity: Record<string, unknown> | null, verificationId: string | null) => {
    const u = (await ctx.db.query<any>('SELECT created_at, phone_last4 FROM users WHERE id = $1', [userId])).rows[0];
    const v = verificationId
      ? (await ctx.db.query<any>('SELECT id, status, verified_at, assurance_level, device_binding_strength FROM verifications WHERE id = $1', [verificationId])).rows[0]
      : (await ctx.db.query<any>('SELECT id, status, verified_at, assurance_level, device_binding_strength FROM verifications WHERE user_id = $1 AND superseded_at IS NULL', [userId])).rows[0];
    let id = identity;
    if (!id && v) {
      const r = (await ctx.db.query<any>('SELECT payload_enc FROM identities WHERE verification_id = $1', [v.id])).rows[0];
      id = r ? ctx.keys.decryptJson<Record<string, unknown>>(r.payload_enc, `identity:${v.id}`) : null;
    }
    const face = v ? (await ctx.db.query<any>("SELECT detail FROM check_results WHERE verification_id = $1 AND check_key = 'face_match' ORDER BY id DESC LIMIT 1", [v.id])).rows[0]?.detail?.score ?? null : null;
    return {
      userId, accountCreated: u?.created_at ?? null, phoneLast4: u?.phone_last4 ?? null, status: v?.status ?? null, verifiedAt: v?.verified_at ?? null, assurance: v?.assurance_level ?? null,
      deviceBinding: v?.device_binding_strength ?? null, faceScore: typeof face === 'number' ? face : null,
      name: id ? [id.firstName, id.lastName].filter(Boolean).join(' ') : null, dateOfBirth: (id?.dateOfBirth as string) ?? null,
    };
  };
  const holder = await side(c.holder_user_id, null, null);
  const applicant = await side(c.user_id, applicantIdentity, c.verification_id);
  const norm = (x: string | null) => (x ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  return { holder, applicant, sameName: !!holder.name && norm(holder.name) === norm(applicant.name), sameDateOfBirth: !!holder.dateOfBirth && holder.dateOfBirth === applicant.dateOfBirth };
}

export async function viewEvidence(ctx: Ctx, a: AdminSession, evidenceId: string) {
  const e = (await ctx.db.query<any>('SELECT e.*, s.user_id FROM evidence e JOIN idv_sessions s ON s.id = e.idv_session_id WHERE e.id = $1', [evidenceId])).rows[0];
  if (!e || e.deleted_at) throw notFound('Evidence not available');
  // ID photos are the most valuable thing here. Limit how many one person can open, and flag unusual browsing.
  const lim = await hit(ctx.kv, `evi:${a.adminId}`, ctx.cfg.EVIDENCE_VIEWS_PER_HOUR, 3600);
  if (!lim.allowed) {
    await raiseAlert(ctx, 'evidence_bulk_view', 'high', a.adminId, { who: a.email, limitPerHour: ctx.cfg.EVIDENCE_VIEWS_PER_HOUR, reason: 'view limit reached' });
    throw tooMany('EVIDENCE_LIMIT', 'You have opened a lot of photos this hour. Wait a while, or ask an administrator.', lim.retryAfter);
  }
  const people = Number((await ctx.db.query<{ n: string }>(
    "SELECT count(DISTINCT detail->>'userId') AS n FROM audit_log WHERE actor_id = $1 AND action = 'admin.viewed_evidence' AND ts > $2", [a.adminId, new Date(ctx.now().getTime() - 3_600_000).toISOString()])).rows[0]!.n);
  if (people >= ctx.cfg.EVIDENCE_ALERT_PEOPLE_PER_HOUR) await raiseAlert(ctx, 'evidence_bulk_view', 'high', a.adminId, { who: a.email, differentPeopleInLastHour: people });
  await audit(ctx.db, { actorType: 'admin', actorId: a.adminId, action: 'admin.viewed_evidence', subjectType: 'evidence', subjectId: evidenceId, detail: { kind: e.kind, userId: e.user_id } });
  return { bytes: await ctx.vault.get(e.storage_key), mime: e.mime as string };
}

export async function resolveReview(ctx: Ctx, a: AdminSession, caseId: string, i: { decision: 'approve' | 'reject'; reasonCode: string; note: string; ownershipChecked?: boolean }) {
  if (i.note.trim().length < 10) throw badRequest('NOTE_REQUIRED', 'Write a note of at least 10 characters explaining the decision.');
  return ctx.db.tx(async (t) => {
    const c = (await t.query<any>('SELECT * FROM review_cases WHERE id = $1 FOR UPDATE', [caseId])).rows[0];
    if (!c) throw notFound('Case not found');
    if (c.resolved_at) throw conflict('ALREADY_RESOLVED', 'This case was already resolved.');
    // Hard controls cannot be waved through by a person. Only soft doubts can be approved.
    const isDuplicate = (c.reason_codes as string[]).includes('DUPLICATE_DOCUMENT');
    // A document claimed by two accounts is an ownership dispute. Only an administrator settles it, and approving means
    // they checked in person that this applicant is the real owner (the other account is then suspended).
    if (isDuplicate) {
      if (a.role !== 'admin') throw forbidden('ADMIN_ONLY', 'Only an administrator can decide a document claimed by two accounts.');
      if (i.decision === 'approve' && i.ownershipChecked !== true) throw badRequest('OWNERSHIP_CHECK_REQUIRED', 'Confirm you checked in person that this person owns the document.');
      if (i.decision === 'approve' && i.note.trim().length < 20) throw badRequest('NOTE_REQUIRED', 'Describe how ownership was proven (at least 20 characters).');
    } else if (i.decision === 'approve' && !c.overridable) throw forbidden('NOT_OVERRIDABLE', 'This case contains a control that cannot be overridden.');

    const idv = (await t.query<any>('SELECT id, device_binding_strength, assisted_by FROM idv_sessions WHERE verification_id = $1 ORDER BY created_at DESC LIMIT 1', [c.verification_id])).rows[0];
    // Someone who helped the person through the check must not also be the one who decides it.
    if (idv?.assisted_by && idv.assisted_by === a.adminId) throw forbidden('OWN_ASSISTED_CASE', 'You helped this person through the check, so another member of staff must decide it.');
    const now = ctx.now();
    const patch: Record<string, unknown> = { decision_basis: 'manual_review', decided_at: now, overridable: false };
    if (i.decision === 'approve') {
      const doc = (await t.query<any>('SELECT doc_expiry::text AS doc_expiry FROM identities WHERE verification_id = $1', [c.verification_id])).rows[0];
      const maxMs = ctx.cfg.VERIFICATION_MAX_AGE_DAYS * 86_400_000;
      const docExp = doc?.doc_expiry ? new Date(`${doc.doc_expiry}T23:59:59Z`).getTime() : Infinity;
      Object.assign(patch, { assurance_level: assuranceFor(idv.device_binding_strength), verified_at: now, expires_at: new Date(Math.min(now.getTime() + maxMs, docExp)) });
    }
    await transition(t, c.verification_id, i.decision === 'approve' ? 'VERIFIED' : 'FAILED', {
      actorType: 'admin',
      actorId: a.adminId,
      reasonCodes: i.decision === 'approve' ? [] : [i.reasonCode],
      note: i.note,
      patch,
    });
    await t.query('UPDATE review_cases SET resolved_at = $2, resolution = $3, reviewer_id = $4, reviewer_reason_code = $5, note = $6 WHERE id = $1', [caseId, now, i.decision, a.adminId, i.reasonCode, i.note]);
    await scheduleEvidenceDeletion(ctx, t, idv.id);
    if (isDuplicate && i.decision === 'approve' && c.holder_user_id) {
      const hv = (await t.query<any>("SELECT id FROM verifications WHERE user_id = $1 AND superseded_at IS NULL AND status = 'VERIFIED'", [c.holder_user_id])).rows[0];
      if (hv) {
        await transition(t, hv.id, 'SUSPENDED', { actorType: 'admin', actorId: a.adminId, reasonCodes: ['DUPLICATE_OWNERSHIP_DISPUTE'], note: `Another account proved ownership of this document (case ${caseId}).` });
        await t.query('UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [c.holder_user_id]);
      }
    }
    if (i.decision === 'reject') {
      const fp = (await t.query<any>('SELECT doc_fingerprint FROM identities WHERE verification_id = $1', [c.verification_id])).rows[0]?.doc_fingerprint ?? null;
      const s = (await t.query<any>('SELECT user_id, document_type FROM idv_sessions WHERE id = $1', [idv.id])).rows[0];
      await blockDocument(t, { userId: s.user_id, documentType: s.document_type, fingerprint: fp, reason: i.reasonCode, verificationId: c.verification_id });
    }
    return { status: i.decision === 'approve' ? 'VERIFIED' : 'FAILED' };
  });
}

export async function suspend(ctx: Ctx, a: AdminSession, userId: string, reason: string) {
  if (reason.trim().length < 10) throw badRequest('NOTE_REQUIRED', 'Write a reason of at least 10 characters.');
  return ctx.db.tx(async (t) => {
    const v = (await t.query<any>('SELECT id FROM verifications WHERE user_id = $1 AND superseded_at IS NULL', [userId])).rows[0];
    if (!v) throw notFound('No verification record');
    await transition(t, v.id, 'SUSPENDED', { actorType: 'admin', actorId: a.adminId, reasonCodes: ['ADMIN_SUSPENDED'], note: reason });
    await t.query("UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [userId]);
    return { status: 'SUSPENDED' };
  });
}

export async function reinstate(ctx: Ctx, a: AdminSession, userId: string, reason: string) {
  if (reason.trim().length < 10) throw badRequest('NOTE_REQUIRED', 'Write a reason of at least 10 characters.');
  return ctx.db.tx(async (t) => {
    const v = (await t.query<any>('SELECT id, expires_at FROM verifications WHERE user_id = $1 AND superseded_at IS NULL', [userId])).rows[0];
    if (!v) throw notFound('No verification record');
    // A suspension must never extend a verification past its expiry.
    const expired = v.expires_at && new Date(v.expires_at) <= ctx.now();
    await transition(t, v.id, expired ? 'EXPIRED' : 'VERIFIED', { actorType: 'admin', actorId: a.adminId, reasonCodes: expired ? ['VERIFICATION_EXPIRED'] : [], note: reason });
    return { status: expired ? 'EXPIRED' : 'VERIFIED' };
  });
}

export async function funnel(ctx: Ctx) {
  const { rows } = await ctx.db.query<{ status: string; n: string }>('SELECT status, count(*) AS n FROM verifications WHERE superseded_at IS NULL GROUP BY status');
  const out: Record<string, number> = { PENDING: 0, IN_PROGRESS: 0, VERIFIED: 0, UNDER_REVIEW: 0, FAILED: 0, EXPIRED: 0, SUSPENDED: 0 };
  for (const r of rows) out[r.status] = Number(r.n);
  const open = Number((await ctx.db.query<{ n: string }>('SELECT count(*) AS n FROM review_cases WHERE resolved_at IS NULL')).rows[0]!.n);
  return { byStatus: out, openReviews: open, appeals: await appealStats(ctx), alerts: await openAlertCount(ctx) };
}

/** Lookup by phone without ever storing or returning the number in the clear. */
export async function findUserByPhone(ctx: Ctx, a: AdminSession, phoneE164: string) {
  const r = (await ctx.db.query<any>('SELECT id, phone_last4, created_at FROM users WHERE phone_hash = $1', [ctx.keys.hmac('phone', phoneE164)])).rows[0];
  await audit(ctx.db, { actorType: 'admin', actorId: a.adminId, action: 'admin.user_lookup', subjectType: 'user', subjectId: r?.id ?? 'none' });
  if (!r) throw notFound('No such user');
  return { userId: r.id as string, phoneLast4: r.phone_last4 as string, createdAt: r.created_at };
}

const scoreOf = (checks: any[], key: string) => {
  const v = checks.find((c) => c.check_key === key)?.detail?.score;
  return typeof v === 'number' ? v : null;
};

/**
 * Every failed attempt, newest first, including attempts the person has since replaced. No personal data:
 * the user id, the last four phone digits, the reasons and the engine scores.
 */
export async function listFailures(ctx: Ctx, limit = 200) {
  const { rows } = await ctx.db.query<any>(
    `SELECT v.id, v.user_id, v.reason_codes, v.decision_basis, v.decided_at, v.superseded_at, u.phone_last4,
            (SELECT document_type FROM idv_sessions s WHERE s.verification_id = v.id ORDER BY s.created_at DESC LIMIT 1) AS document_type,
            (SELECT au.name FROM idv_sessions s JOIN admin_users au ON au.id = s.assisted_by WHERE s.verification_id = v.id LIMIT 1) AS assisted_by,
            (SELECT count(*) FROM verifications x WHERE x.user_id = v.user_id AND x.status = 'FAILED') AS user_failures,
            (SELECT CASE WHEN a.resolution IS NULL THEN 'open' ELSE a.resolution END FROM appeals a WHERE a.verification_id = v.id) AS appeal_state,
            (SELECT a.id FROM appeals a WHERE a.verification_id = v.id) AS appeal_id
       FROM verifications v JOIN users u ON u.id = v.user_id
      WHERE v.status = 'FAILED' ORDER BY v.decided_at DESC NULLS LAST LIMIT $1`,
    [limit],
  );
  const ids = rows.map((r) => r.id);
  const checks = ids.length
    ? (await ctx.db.query<any>('SELECT verification_id, check_key, outcome, terminal, reason, detail FROM check_results WHERE verification_id = ANY($1::uuid[]) ORDER BY id', [ids])).rows
    : [];
  const blocks = (await ctx.db.query<any>('SELECT verification_id FROM document_blocks WHERE lifted_at IS NULL')).rows.map((b) => b.verification_id);
  const items = rows.map((r) => {
    const ch = checks.filter((c) => c.verification_id === r.id);
    const codes: string[] = r.reason_codes ?? [];
    return {
      id: r.id, userId: r.user_id, phoneLast4: r.phone_last4, documentType: r.document_type, reasonCodes: codes,
      severity: severityFor(codes), risk: riskScore(ch), decisionBasis: r.decision_basis, decidedAt: r.decided_at,
      current: !r.superseded_at, userFailures: Number(r.user_failures), documentBlocked: blocks.includes(r.id), assistedBy: r.assisted_by ?? null, appeal: r.appeal_state ?? null, appealId: r.appeal_id ?? null,
      scores: { face: scoreOf(ch, 'face_match'), liveness: scoreOf(ch, 'liveness'), document: scoreOf(ch, 'document_consistency') },
    };
  });
  const byReason: Record<string, number> = {};
  for (const it of items) for (const c of it.reasonCodes) byReason[c] = (byReason[c] ?? 0) + 1;
  const bySeverity = { critical: 0, high: 0, medium: 0, low: 0 } as Record<string, number>;
  for (const it of items) bySeverity[it.severity]!++;
  const dayAgo = ctx.now().getTime() - 86_400_000;
  const activeBlocks = Number((await ctx.db.query<{ n: string }>('SELECT count(*) AS n FROM document_blocks WHERE lifted_at IS NULL')).rows[0]!.n);
  return {
    items,
    summary: {
      total: items.length,
      last24h: items.filter((i) => i.decidedAt && new Date(i.decidedAt).getTime() >= dayAgo).length,
      repeatUsers: new Set(items.filter((i) => i.userFailures > 1).map((i) => i.userId)).size,
      activeBlocks, byReason, bySeverity,
    },
  };
}

/** One failed attempt end to end: what the engine saw, why it failed, what happened before and after. */
export async function failureDetail(ctx: Ctx, a: AdminSession, verificationId: string) {
  const v = (await ctx.db.query<any>('SELECT v.*, u.phone_last4, u.created_at AS user_created FROM verifications v JOIN users u ON u.id = v.user_id WHERE v.id = $1', [verificationId])).rows[0];
  if (!v || v.status !== 'FAILED') throw notFound('Failed attempt not found');
  const checks = (await ctx.db.query<any>('SELECT check_key, outcome, terminal, overridable, reason, detail, provider, provider_version, model_versions, policy_version, created_at FROM check_results WHERE verification_id = $1 ORDER BY id', [verificationId])).rows;
  const transitions = (await ctx.db.query<any>('SELECT from_status, to_status, actor_type, actor_id, reason_codes, note, created_at FROM verification_transitions WHERE verification_id = $1 ORDER BY id', [verificationId])).rows;
  const session = (await ctx.db.query<any>(
    'SELECT id, provider, document_type, country_code, device_binding_strength, (SELECT name FROM admin_users WHERE id = assisted_by) AS assisted_by_name, phone_verified_at, device_authenticated_at, created_at, front_at, back_at, liveness_at, finalized_at FROM idv_sessions WHERE verification_id = $1 ORDER BY created_at DESC LIMIT 1',
    [verificationId],
  )).rows[0] ?? null;
  const evidence = session
    ? (await ctx.db.query<any>('SELECT id, kind, mime, size_bytes, sha256, deleted_at, delete_after FROM evidence WHERE idv_session_id = $1 ORDER BY created_at', [session.id])).rows
    : [];
  const review = (await ctx.db.query<any>('SELECT c.opened_at, c.reason_codes, c.resolved_at, c.resolution, c.reviewer_reason_code, c.note, au.name AS reviewer FROM review_cases c LEFT JOIN admin_users au ON au.id = c.reviewer_id WHERE c.verification_id = $1', [verificationId])).rows[0] ?? null;
  const history = (await ctx.db.query<any>(
    `SELECT v.id, v.status, v.reason_codes, v.decided_at, v.created_at, (SELECT document_type FROM idv_sessions s WHERE s.verification_id = v.id ORDER BY s.created_at DESC LIMIT 1) AS document_type
       FROM verifications v WHERE v.user_id = $1 ORDER BY v.created_at`,
    [v.user_id],
  )).rows;
  const blocks = (await ctx.db.query<any>('SELECT b.id, b.document_type, b.reason_code, b.verification_id, b.created_at, b.lifted_at, b.lift_note, au.name AS lifted_by FROM document_blocks b LEFT JOIN admin_users au ON au.id = b.lifted_by WHERE b.user_id = $1 ORDER BY b.created_at', [v.user_id])).rows;
  const codes: string[] = v.reason_codes ?? [];
  await audit(ctx.db, { actorType: 'admin', actorId: a.adminId, action: 'admin.viewed_failure', subjectType: 'verification', subjectId: verificationId, detail: { userId: v.user_id } });
  return {
    id: v.id, userId: v.user_id, phoneLast4: v.phone_last4, userCreated: v.user_created,
    reasonCodes: codes, explanations: Object.fromEntries(codes.map((c) => [c, STAFF_EXPLANATIONS[c] ?? 'No description for this code.'])),
    severity: severityFor(codes), risk: riskScore(checks), decisionBasis: v.decision_basis, decidedAt: v.decided_at, createdAt: v.created_at,
    policyVersion: v.policy_version, current: !v.superseded_at,
    thresholds: { faceMatch: ctx.cfg.FACE_MATCH_THRESHOLD, faceRejectBelow: ctx.cfg.FACE_REJECT_BELOW },
    checks, transitions, session, evidence, review, history, blocks,
    appeal: await (async () => { const a = (await ctx.db.query<any>('SELECT id, note, hard, opened_at, due_at, resolved_at, resolution, reviewer_reason_code, reviewer_note FROM appeals WHERE verification_id = $1', [verificationId])).rows[0]; return a ? { id: a.id, note: a.note, hard: a.hard, openedAt: a.opened_at, dueAt: a.due_at, resolvedAt: a.resolved_at, state: a.resolution ?? 'open', reviewerReasonCode: a.reviewer_reason_code, reviewerNote: a.reviewer_note } : null; })(),
    identityKept: false,
  };
}

export async function liftBlock(ctx: Ctx, a: AdminSession, blockId: string, note: string) {
  if (note.trim().length < 10) throw badRequest('NOTE_REQUIRED', 'Write a reason of at least 10 characters.');
  const b = (await ctx.db.query<any>('SELECT * FROM document_blocks WHERE id = $1', [blockId])).rows[0];
  if (!b) throw notFound('Block not found');
  if (b.lifted_at) throw conflict('ALREADY_LIFTED', 'This block was already lifted.');
  await ctx.db.query('UPDATE document_blocks SET lifted_at = $2, lifted_by = $3, lift_note = $4 WHERE id = $1', [blockId, ctx.now(), a.adminId, note]);
  await audit(ctx.db, { actorType: 'admin', actorId: a.adminId, action: 'document.block_lifted', subjectType: 'user', subjectId: b.user_id, detail: { blockId, documentType: b.document_type } });
  return { lifted: true };
}
