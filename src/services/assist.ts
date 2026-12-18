import { randomBytes } from 'node:crypto';
import type { Ctx } from '../context.js';
import { audit } from '../lib/audit.js';
import { sha256Hex } from '../lib/crypto.js';
import { badRequest, tooMany } from '../lib/errors.js';
import { raiseAlert } from './alerts.js';
import type { AdminSession } from './admin.js';

const ALPH = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L: read aloud at a counter
const TTL_MIN = 15;
const norm = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, '');
const hashOf = (c: string) => sha256Hex(`assist:${norm(c)}`);

/** A staff member starts an assisted check. The code is shown once; only its hash is stored. Single use, 15 minutes. */
export async function createAssistCode(ctx: Ctx, a: AdminSession) {
  // A helper creating dozens of codes a day is either very busy or verifying people who are not in front of them.
  const today = Number((await ctx.db.query<{ n: string }>('SELECT count(*) AS n FROM assist_codes WHERE admin_id = $1 AND created_at > $2', [a.adminId, new Date(ctx.now().getTime() - 86_400_000)])).rows[0]!.n);
  if (today >= ctx.cfg.ASSIST_CODES_PER_DAY) {
    await raiseAlert(ctx, 'assist_volume', 'medium', a.adminId, { who: a.email, codesInLastDay: today });
    throw tooMany('ASSIST_LIMIT', 'You have made a lot of staff codes today. Ask an administrator to review before making more.', 3600);
  }
  const bytes = randomBytes(8);
  const raw = Array.from(bytes, (b) => ALPH[b % ALPH.length]).join('');
  const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
  const expiresAt = new Date(ctx.now().getTime() + TTL_MIN * 60_000);
  await ctx.db.query('INSERT INTO assist_codes (code_hash, admin_id, expires_at) VALUES ($1,$2,$3)', [hashOf(code), a.adminId, expiresAt]);
  await audit(ctx.db, { actorType: 'admin', actorId: a.adminId, action: 'assist.code_created', subjectType: 'admin', subjectId: a.adminId, detail: { expiresAt } });
  return { code, expiresAt };
}

async function live(ctx: Pick<Ctx, 'db' | 'now'>, code: string) {
  const r = (await ctx.db.query<any>('SELECT c.*, a.name, a.disabled_at FROM assist_codes c JOIN admin_users a ON a.id = c.admin_id WHERE c.code_hash = $1', [hashOf(code)])).rows[0];
  if (!r || r.used_at || new Date(r.expires_at) <= ctx.now() || r.disabled_at) throw badRequest('ASSIST_CODE_INVALID', 'This staff code is not valid. Ask the staff member for a new one.');
  return r;
}

/** Lets the app show who is helping before the person signs in. Returns the staff member's display name only. */
export async function peekAssistCode(ctx: Pick<Ctx, 'db' | 'now'>, code: string) {
  const r = await live(ctx, code);
  return { staffName: r.name as string, expiresAt: r.expires_at as Date };
}

/** Marks the code used, in the same step that signs the person in. A code helps exactly one person. */
export async function claimAssistCode(ctx: Ctx, code: string, userId: string): Promise<string> {
  const r = await live(ctx, code);
  const res = await ctx.db.query('UPDATE assist_codes SET used_at = $2, user_id = $3 WHERE code_hash = $1 AND used_at IS NULL', [hashOf(code), ctx.now(), userId]);
  if (!res.rowCount) throw badRequest('ASSIST_CODE_INVALID', 'This staff code is not valid. Ask the staff member for a new one.');
  await audit(ctx.db, { actorType: 'admin', actorId: r.admin_id, action: 'assist.started', subjectType: 'user', subjectId: userId });
  return r.admin_id as string;
}

/** Recent assisted checks, so a supervisor can see who helped whom and how it went. */
export async function listAssisted(ctx: Ctx, limit = 100) {
  const { rows } = await ctx.db.query<any>(
    `SELECT s.id, s.user_id, s.document_type, s.created_at, s.status AS session_status, v.status, v.assurance_level, v.reason_codes, a.name AS staff, a.id AS staff_id
       FROM idv_sessions s JOIN verifications v ON v.id = s.verification_id JOIN admin_users a ON a.id = s.assisted_by
      WHERE s.assisted_by IS NOT NULL ORDER BY s.created_at DESC LIMIT $1`, [limit]);
  const byStaff: Record<string, number> = {};
  for (const r of rows) byStaff[r.staff] = (byStaff[r.staff] ?? 0) + 1;
  return {
    items: rows.map((r) => ({ id: r.id, userId: r.user_id, documentType: r.document_type, startedAt: r.created_at, status: r.status, assuranceLevel: r.assurance_level, reasonCodes: r.reason_codes ?? [], staff: r.staff, staffId: r.staff_id })),
    byStaff,
  };
}
