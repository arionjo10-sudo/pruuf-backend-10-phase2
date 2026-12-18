import type { Ctx } from '../context.js';
import { randomToken, sha256Hex } from '../lib/crypto.js';
import { unauthorized } from '../lib/errors.js';

export interface UserSession {
  userId: string;
  tokenHash: string;
  phoneVerifiedAt: Date;
  deviceId: string | null;
  deviceAuthenticatedAt: Date | null;
  /** Staff member helping at a branch, when this is an assisted session. */
  assistedBy: string | null;
}

export async function createSession(ctx: Ctx, userId: string, phoneVerifiedAt: Date, assistedBy: string | null = null) {
  const token = randomToken(32);
  // An assisted session runs on a shared branch device, so it is kept short.
  const ttl = assistedBy ? Math.min(ctx.cfg.SESSION_TTL_SEC, 30 * 60) : ctx.cfg.SESSION_TTL_SEC;
  const expires = new Date(ctx.now().getTime() + ttl * 1000);
  await ctx.db.query('INSERT INTO user_sessions (token_hash, user_id, expires_at, phone_verified_at, assisted_by) VALUES ($1,$2,$3,$4,$5)', [sha256Hex(token), userId, expires, phoneVerifiedAt, assistedBy]);
  return { token, expiresAt: expires };
}

/** Only a hash of the bearer token is stored, so a database leak does not hand out live sessions. */
export async function requireSession(ctx: Ctx, header: string | undefined): Promise<UserSession> {
  const m = header?.match(/^Bearer ([\w-]{20,})$/);
  if (!m) throw unauthorized();
  const h = sha256Hex(m[1]!);
  const { rows } = await ctx.db.query<any>('SELECT * FROM user_sessions WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > $2', [h, ctx.now()]);
  const s = rows[0];
  if (!s) throw unauthorized();
  return {
    userId: s.user_id,
    tokenHash: h,
    phoneVerifiedAt: new Date(s.phone_verified_at),
    deviceId: s.device_id,
    deviceAuthenticatedAt: s.device_authenticated_at ? new Date(s.device_authenticated_at) : null,
    assistedBy: s.assisted_by ?? null,
  };
}

export async function revokeSession(ctx: Ctx, tokenHash: string) {
  await ctx.db.query('UPDATE user_sessions SET revoked_at = $2 WHERE token_hash = $1', [tokenHash, ctx.now()]);
}
