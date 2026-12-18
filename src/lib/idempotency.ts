import type { Ctx } from '../context.js';
import { canonical, sha256Hex } from './crypto.js';
import { AppError, conflict } from './errors.js';

/**
 * Makes a state-changing call safe to retry. Same key and same body returns the stored answer without running
 * the work again. Same key with a different body is a client bug and is refused. If the work throws, the key is
 * released so a corrected retry can proceed.
 */
export async function idempotent<T>(ctx: Ctx, scope: string, key: string | undefined, body: unknown, fn: () => Promise<T>): Promise<T> {
  if (!key) return fn();
  if (!/^[\w.:-]{8,128}$/.test(key)) throw new AppError(400, 'BAD_IDEMPOTENCY_KEY', 'Idempotency-Key must be 8 to 128 URL-safe characters.');
  const keyHash = sha256Hex(key);
  const reqHash = sha256Hex(canonical(body ?? null));
  const ins = await ctx.db.query('INSERT INTO idempotency_keys (scope, key_hash, request_hash) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [scope, keyHash, reqHash]);
  if (!ins.rowCount) {
    const row = (await ctx.db.query<any>('SELECT request_hash, response FROM idempotency_keys WHERE scope = $1 AND key_hash = $2', [scope, keyHash])).rows[0];
    if (row.request_hash !== reqHash) throw new AppError(422, 'IDEMPOTENCY_MISMATCH', 'This Idempotency-Key was used with a different request.');
    if (row.response === null || row.response === undefined) throw conflict('REQUEST_IN_PROGRESS', 'The original request is still running.');
    return row.response as T;
  }
  try {
    const out = await fn();
    await ctx.db.query('UPDATE idempotency_keys SET response = $3::jsonb, status_code = 200 WHERE scope = $1 AND key_hash = $2', [scope, keyHash, JSON.stringify(out ?? {})]);
    return out;
  } catch (e) {
    await ctx.db.query('DELETE FROM idempotency_keys WHERE scope = $1 AND key_hash = $2', [scope, keyHash]);
    throw e;
  }
}
