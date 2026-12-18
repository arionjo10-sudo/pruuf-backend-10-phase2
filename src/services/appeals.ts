import { randomUUID } from 'node:crypto';
import type { Ctx } from '../context.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { severityFor, STAFF_EXPLANATIONS } from '../domain/policy.js';
import type { AdminSession } from './admin.js';

/** A control a reviewer may not overturn alone: a duplicate or blocked document, suspected fraud, or a failed liveness check. */
export const isHardFailure = (codes: string[]) => severityFor(codes) === 'critical' || codes.includes('LIVENESS_FAILED');

export type AppealState = 'open' | 'overturned' | 'upheld';
const stateOf = (r: { resolution: string | null }): AppealState => (r.resolution as AppealState | null) ?? 'open';

/** What the person may see about their appeal. Reviewer notes and signals stay server-side. */
export function citizenAppeal(r: any, now: Date) {
  if (!r) return null;
  const state = stateOf(r);
  return {
    state,
    openedAt: r.opened_at,
    dueAt: r.due_at,
    overdue: state === 'open' && new Date(r.due_at).getTime() < now.getTime(),
    retryAvailable: state === 'overturned' && !r.retry_used_at,
    message:
      state === 'open'
        ? 'A person on our team is looking at your attempt again. We will tell you the result here.'
        : state === 'overturned'
          ? 'A person checked and agreed the first result should not stand. You can try again now.'
          : 'A person checked and the result stands. You can still try again with a different document.',
  };
}

export async function appealFor(ctx: Pick<Ctx, 'db'>, verificationId: string) {
  return (await ctx.db.query<any>('SELECT * FROM appeals WHERE verification_id = $1', [verificationId])).rows[0] ?? null;
}

export async function openAppeal(ctx: Ctx, userId: string, note: string | undefined) {
  const v = (await ctx.db.query<any>('SELECT * FROM verifications WHERE user_id = $1 AND superseded_at IS NULL', [userId])).rows[0];
  if (!v || v.status !== 'FAILED') throw conflict('NOTHING_TO_APPEAL', 'There is no failed attempt to appeal.');
  const codes: string[] = v.reason_codes ?? [];
  const id = randomUUID();
  const now = ctx.now();
  const due = new Date(now.getTime() + ctx.cfg.APPEAL_TARGET_HOURS * 3_600_000);
  try {
    await ctx.db.tx(async (t) => {
      await t.query('INSERT INTO appeals (id, verification_id, user_id, note, reason_codes, hard, opened_at, due_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8)', [id, v.id, userId, note?.trim() || null, JSON.stringify(codes), isHardFailure(codes), now, due]);
      await audit(t, { actorType: 'user', actorId: userId, action: 'appeal.opened', subjectType: 'verification', subjectId: v.id, detail: { appealId: id, hasNote: !!note?.trim() } });
    });
  } catch (e: any) {
    if (e?.code === '23505' || /unique|duplicate/i.test(String(e?.message))) throw conflict('APPEAL_EXISTS', 'You already asked for this attempt to be checked.');
    throw e;
  }
  return citizenAppeal(await appealFor(ctx, v.id), now)!;
}

export async function listAppeals(ctx: Ctx, open = true) {
  const { rows } = await ctx.db.query<any>(
    `SELECT a.*, u.phone_last4,
            (SELECT document_type FROM idv_sessions s WHERE s.verification_id = a.verification_id ORDER BY s.created_at DESC LIMIT 1) AS document_type
       FROM appeals a JOIN users u ON u.id = a.user_id
      WHERE ${open ? 'a.resolved_at IS NULL' : 'a.resolved_at IS NOT NULL'} ORDER BY ${open ? 'a.due_at ASC' : 'a.resolved_at DESC'} LIMIT 200`,
  );
  const now = ctx.now().getTime();
  return rows.map((r) => ({
    id: r.id, verificationId: r.verification_id, userId: r.user_id, phoneLast4: r.phone_last4, documentType: r.document_type,
    reasonCodes: r.reason_codes, hard: r.hard, openedAt: r.opened_at, dueAt: r.due_at, overdue: !r.resolved_at && new Date(r.due_at).getTime() < now,
    state: stateOf(r), resolvedAt: r.resolved_at,
  }));
}

/** Full appeal for the console. Opening it is itself written to the audit log. */
export async function appealDetail(ctx: Ctx, a: AdminSession, id: string) {
  const r = (await ctx.db.query<any>('SELECT a.*, u.phone_last4 FROM appeals a JOIN users u ON u.id = a.user_id WHERE a.id = $1', [id])).rows[0];
  if (!r) throw notFound('Appeal not found');
  const checks = (await ctx.db.query<any>('SELECT check_key, outcome, terminal, reason, detail FROM check_results WHERE verification_id = $1 ORDER BY id', [r.verification_id])).rows;
  const evidence = (await ctx.db.query<any>(
    'SELECT e.id, e.kind, e.mime, e.size_bytes, e.deleted_at FROM evidence e JOIN idv_sessions s ON s.id = e.idv_session_id WHERE s.verification_id = $1 ORDER BY e.created_at', [r.verification_id])).rows;
  const past = (await ctx.db.query<any>('SELECT status, reason_codes, decided_at FROM verifications WHERE user_id = $1 AND id <> $2 ORDER BY created_at', [r.user_id, r.verification_id])).rows;
  const reviewer = r.reviewer_id ? (await ctx.db.query<any>('SELECT name FROM admin_users WHERE id = $1', [r.reviewer_id])).rows[0]?.name ?? null : null;
  await audit(ctx.db, { actorType: 'admin', actorId: a.adminId, action: 'admin.viewed_appeal', subjectType: 'appeal', subjectId: id, detail: { userId: r.user_id } });
  const codes: string[] = r.reason_codes ?? [];
  return {
    id: r.id, verificationId: r.verification_id, userId: r.user_id, phoneLast4: r.phone_last4, note: r.note, reasonCodes: codes,
    explanations: Object.fromEntries(codes.map((c) => [c, STAFF_EXPLANATIONS[c] ?? 'No description for this code.'])),
    hard: r.hard, state: stateOf(r), openedAt: r.opened_at, dueAt: r.due_at, overdue: !r.resolved_at && new Date(r.due_at).getTime() < ctx.now().getTime(),
    resolvedAt: r.resolved_at, reviewer, reviewerReasonCode: r.reviewer_reason_code, reviewerNote: r.reviewer_note, retryUsed: !!r.retry_used_at,
    checks, evidence, otherAttempts: past.map((p) => ({ status: p.status, reasonCodes: p.reason_codes, decidedAt: p.decided_at })),
  };
}

/**
 * Overturn = the first result should not stand: lift the document block that attempt caused and give one free retry.
 * Uphold = the result stands. A hard control can only be overturned by an admin.
 */
export async function resolveAppeal(ctx: Ctx, a: AdminSession, id: string, i: { decision: 'overturn' | 'uphold'; reasonCode: string; note: string }) {
  if (i.note.trim().length < 10) throw badRequest('NOTE_REQUIRED', 'Write a note of at least 10 characters explaining the decision.');
  return ctx.db.tx(async (t) => {
    const r = (await t.query<any>('SELECT * FROM appeals WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!r) throw notFound('Appeal not found');
    if (r.resolved_at) throw conflict('ALREADY_RESOLVED', 'This appeal was already decided.');
    const helper = (await t.query<any>('SELECT assisted_by FROM idv_sessions WHERE verification_id = $1 AND assisted_by IS NOT NULL LIMIT 1', [r.verification_id])).rows[0];
    if (helper?.assisted_by === a.adminId) throw forbidden('OWN_ASSISTED_CASE', 'You helped this person through the check, so another member of staff must decide it.');
    if (i.decision === 'overturn' && r.hard && a.role !== 'admin') throw forbidden('ADMIN_REQUIRED', 'This failure is a hard control. Only an admin can overturn it.');
    const now = ctx.now();
    const resolution = i.decision === 'overturn' ? 'overturned' : 'upheld';
    await t.query('UPDATE appeals SET resolved_at = $2, resolution = $3, reviewer_id = $4, reviewer_reason_code = $5, reviewer_note = $6 WHERE id = $1', [id, now, resolution, a.adminId, i.reasonCode, i.note]);
    let lifted = 0;
    if (i.decision === 'overturn') {
      const res = await t.query('UPDATE document_blocks SET lifted_at = $2, lifted_by = $3, lift_note = $4 WHERE verification_id = $1 AND lifted_at IS NULL', [r.verification_id, now, a.adminId, `Appeal overturned: ${i.note}`]);
      lifted = res.rowCount ?? 0;
    }
    await audit(t, { actorType: 'admin', actorId: a.adminId, action: `appeal.${resolution}`, subjectType: 'verification', subjectId: r.verification_id, detail: { appealId: id, userId: r.user_id, reasonCode: i.reasonCode, blocksLifted: lifted } });
    return { state: resolution, blocksLifted: lifted };
  });
}

/** True when this person holds an overturned appeal whose free retry is not used yet. */
export async function freeRetryAvailable(q: { query: Ctx['db']['query'] }, userId: string) {
  return (await q.query("SELECT 1 FROM appeals WHERE user_id = $1 AND resolution = 'overturned' AND retry_used_at IS NULL LIMIT 1", [userId])).rowCount > 0;
}
export async function useFreeRetry(t: { query: Ctx['db']['query'] }, userId: string) {
  await t.query("UPDATE appeals SET retry_used_at = now() WHERE id = (SELECT id FROM appeals WHERE user_id = $1 AND resolution = 'overturned' AND retry_used_at IS NULL ORDER BY resolved_at LIMIT 1)", [userId]);
}

export async function appealStats(ctx: Ctx) {
  const r = (await ctx.db.query<any>(
    `SELECT count(*) FILTER (WHERE resolved_at IS NULL) AS open,
            count(*) FILTER (WHERE resolved_at IS NULL AND due_at < $1) AS overdue,
            count(*) FILTER (WHERE resolution = 'overturned') AS overturned,
            count(*) FILTER (WHERE resolution = 'upheld') AS upheld FROM appeals`, [ctx.now()])).rows[0];
  const o = Number(r.overturned), u = Number(r.upheld);
  return { open: Number(r.open), overdue: Number(r.overdue), overturned: o, upheld: u, overturnRate: o + u ? o / (o + u) : null };
}
