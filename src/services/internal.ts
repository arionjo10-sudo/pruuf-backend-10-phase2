import type { Ctx } from '../context.js';
import { forbidden, notFound, unauthorized } from '../lib/errors.js';
import { safeEqual } from '../lib/crypto.js';

/**
 * The seam Phase 2 builds on. Other internal services (a credential issuer, a relying-party API) call this to ask
 * "is this opaque user currently verified, and how strongly?" and subscribe to the events feed. It never returns
 * name, document number, date of birth or phone, so those cannot leak to a service that does not need them.
 */
export function requireService(ctx: Ctx, header: string | undefined): string {
  const m = header?.match(/^Bearer (.+)$/);
  if (!m) throw unauthorized();
  for (const [key, name] of Object.entries(ctx.cfg.serviceKeys)) if (safeEqual(key, m[1]!)) return name;
  throw forbidden('FORBIDDEN', 'Unknown service credential.');
}

export async function userAssurance(ctx: Ctx, userId: string) {
  const v = (await ctx.db.query<any>('SELECT * FROM verifications WHERE user_id = $1 AND superseded_at IS NULL', [userId])).rows[0];
  if (!v) throw notFound('Unknown user');
  const live = v.status === 'VERIFIED' && (!v.expires_at || new Date(v.expires_at) > ctx.now());
  const dev = (await ctx.db.query<{ binding_strength: string }>("SELECT binding_strength FROM devices WHERE user_id = $1 AND status = 'ACTIVE'", [userId])).rows;
  return {
    userId,
    status: v.status as string,
    verified: live,
    assuranceLevel: live ? (v.assurance_level as string) : null,
    decisionBasis: v.decision_basis ?? null,
    policyVersion: v.policy_version ?? null,
    verifiedAt: v.verified_at ?? null,
    expiresAt: v.expires_at ?? null,
    boundDevices: dev.length,
    strongestBinding: dev.some((d) => d.binding_strength === 'device_bound') ? 'device_bound' : dev.length ? 'synced_passkey' : null,
    // Reminder carried in every response so downstream teams do not over-read it.
    scope: 'internal_verified_user_record',
  };
}

/** Cursor-based feed: call again with the last seq you processed. At-least-once, so consumers must be idempotent. */
export async function eventsSince(ctx: Ctx, after: number, limit = 100) {
  const { rows } = await ctx.db.query<any>('SELECT seq, ts, type, subject_id, payload FROM domain_events WHERE seq > $1 ORDER BY seq ASC LIMIT $2', [after, Math.min(limit, 500)]);
  return { events: rows.map((r) => ({ seq: Number(r.seq), at: r.ts, type: r.type, userId: r.subject_id, payload: r.payload })), nextCursor: rows.length ? Number(rows[rows.length - 1].seq) : after };
}
