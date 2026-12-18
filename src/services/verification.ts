import { randomUUID } from 'node:crypto';
import type { Ctx } from '../context.js';
import type { Queryable } from '../db/index.js';
import { audit, emit } from '../lib/audit.js';
import { conflict, notFound } from '../lib/errors.js';
import { assertTransition, EVENT_FOR, type ActorType, type Status } from '../domain/lifecycle.js';
import { citizenMessage } from '../domain/policy.js';
import { appealFor, citizenAppeal, freeRetryAvailable } from './appeals.js';

const PATCHABLE = new Set(['assurance_level', 'decision_basis', 'policy_version', 'overridable', 'device_binding_strength', 'decided_at', 'verified_at', 'expires_at']);

export interface TransitionOpts {
  actorType: ActorType;
  actorId?: string | null;
  reasonCodes?: string[];
  note?: string;
  patch?: Record<string, unknown>;
}

/**
 * The only place a verification's status changes. It locks the row, checks the move is legal, writes the new
 * state, the transition history, the audit entry and the outbox event in the caller's transaction.
 * No personal data goes in the event payload: consumers look the user up through the internal API.
 */
export async function transition(t: Queryable, verificationId: string, to: Status, o: TransitionOpts) {
  const cur = (await t.query<any>('SELECT id, user_id, status, assurance_level FROM verifications WHERE id = $1 FOR UPDATE', [verificationId])).rows[0];
  if (!cur) throw notFound('Verification not found');
  const from = cur.status as Status;
  assertTransition(from, to);

  const sets = ['status = $2', 'updated_at = now()', 'reason_codes = $3::jsonb'];
  const params: unknown[] = [verificationId, to, JSON.stringify(o.reasonCodes ?? [])];
  for (const [k, v] of Object.entries(o.patch ?? {})) {
    if (!PATCHABLE.has(k)) throw new Error(`column not patchable: ${k}`);
    params.push(v);
    sets.push(`${k} = $${params.length}`);
  }
  await t.query(`UPDATE verifications SET ${sets.join(', ')} WHERE id = $1`, params);
  await t.query('INSERT INTO verification_transitions (verification_id, from_status, to_status, actor_type, actor_id, reason_codes, note) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)', [
    verificationId,
    from,
    to,
    o.actorType,
    o.actorId ?? null,
    JSON.stringify(o.reasonCodes ?? []),
    o.note ?? null,
  ]);
  await audit(t, {
    actorType: o.actorType as any,
    actorId: o.actorId ?? null,
    action: `verification.${to.toLowerCase()}`,
    subjectType: 'verification',
    subjectId: verificationId,
    detail: { from, reasonCodes: o.reasonCodes ?? [] },
  });
  const ev = EVENT_FOR[to];
  if (ev) {
    const assurance = (o.patch?.assurance_level as string | undefined) ?? cur.assurance_level ?? null;
    await emit(t, ev, cur.user_id, { verificationId, status: to, assuranceLevel: assurance, reasonCodes: o.reasonCodes ?? [] });
  }
  return { userId: cur.user_id as string, from };
}

export async function currentVerification(q: Queryable, userId: string) {
  const { rows } = await q.query<any>('SELECT * FROM verifications WHERE user_id = $1 AND superseded_at IS NULL', [userId]);
  return rows[0] ?? null;
}

/**
 * A new attempt after a terminal outcome. The old row is kept as history and marked superseded, so the user
 * always has exactly one current record.
 */
export async function startNewAttempt(t: Queryable, userId: string) {
  const cur = await currentVerification(t, userId);
  if (cur && !['FAILED', 'EXPIRED'].includes(cur.status)) throw conflict('VERIFICATION_ACTIVE', 'You already have a verification in progress or completed.');
  if (cur) await t.query('UPDATE verifications SET superseded_at = now() WHERE id = $1', [cur.id]);
  const id = randomUUID();
  await t.query("INSERT INTO verifications (id, user_id, status) VALUES ($1,$2,'PENDING')", [id, userId]);
  return id;
}

/** What the citizen's app may see. Review reasons and fraud signals stay server-side. */
export async function citizenStatus(ctx: Ctx, userId: string) {
  const v = await currentVerification(ctx.db, userId);
  if (!v) throw notFound('No verification record');
  const codes: string[] = v.reason_codes ?? [];
  const base = { state: v.status as Status, assuranceLevel: v.assurance_level ?? null, expiresAt: v.expires_at ?? null, verifiedAt: v.verified_at ?? null };
  switch (v.status as Status) {
    case 'FAILED': {
      const appeal = citizenAppeal(await appealFor(ctx, v.id), ctx.now());
      // While a person is looking again, a new attempt would bury the case, so the app waits for the answer.
      return { ...base, message: citizenMessage(codes), canRetry: appeal?.state !== 'open', canAppeal: !appeal, appeal, freeRetry: await freeRetryAvailable(ctx.db, userId) };
    }
    case 'UNDER_REVIEW':
      return { ...base, message: 'A person on our team is checking your details. This usually takes one working day.', canRetry: false };
    case 'SUSPENDED':
      return { ...base, message: 'Your verification is on hold. Contact support.', canRetry: false };
    case 'EXPIRED':
      return { ...base, message: 'Your verification has expired. Please verify again.', canRetry: true };
    default:
      return { ...base, message: null, canRetry: false };
  }
}

/** Expires verified records whose time is up. Safe to run often and from several instances. */
export async function expireDue(ctx: Ctx): Promise<number> {
  const due = await ctx.db.query<{ id: string }>("SELECT id FROM verifications WHERE status IN ('VERIFIED','SUSPENDED') AND expires_at IS NOT NULL AND expires_at <= $1 AND superseded_at IS NULL", [ctx.now()]);
  let n = 0;
  for (const r of due.rows) {
    try {
      await ctx.db.tx((t) => transition(t, r.id, 'EXPIRED', { actorType: 'system', reasonCodes: ['VERIFICATION_EXPIRED'] }));
      n++;
    } catch {
      /* another instance got there first */
    }
  }
  return n;
}
