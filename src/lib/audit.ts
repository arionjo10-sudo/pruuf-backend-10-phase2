import { canonical, sha256Hex } from './crypto.js';
import { isDb, type Db, type Queryable } from '../db/index.js';

export interface AuditEntry {
  actorType: 'system' | 'user' | 'admin' | 'provider' | 'service';
  actorId?: string | null;
  action: string;
  subjectType?: string;
  subjectId?: string;
  detail?: Record<string, unknown>;
}

const material = (e: { ts: string; actor_type: string; actor_id: string | null; action: string; subject_type: string | null; subject_id: string | null; detail: unknown }) =>
  canonical({ ts: e.ts, actor_type: e.actor_type, actor_id: e.actor_id, action: e.action, subject_type: e.subject_type, subject_id: e.subject_id, detail: e.detail });

/**
 * Appends to a tamper-evident log: each row stores the hash of the previous row. The head row is locked
 * so concurrent writers serialise. Pass a transaction handle to make the entry atomic with the change it records.
 */
export async function audit(q: Queryable | Db, e: AuditEntry): Promise<void> {
  const run = async (t: Queryable) => {
    const head = await t.query<{ hash: string }>('SELECT hash FROM audit_head WHERE id = 1 FOR UPDATE');
    const prev = head.rows[0]!.hash;
    const row = {
      ts: new Date().toISOString(),
      actor_type: e.actorType,
      actor_id: e.actorId ?? null,
      action: e.action,
      subject_type: e.subjectType ?? null,
      subject_id: e.subjectId ?? null,
      detail: e.detail ?? {},
    };
    const hash = sha256Hex(`${prev}|${material(row)}`);
    await t.query(
      'INSERT INTO audit_log (ts, actor_type, actor_id, action, subject_type, subject_id, detail, prev_hash, hash) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)',
      [row.ts, row.actor_type, row.actor_id, row.action, row.subject_type, row.subject_id, JSON.stringify(row.detail), prev, hash],
    );
    await t.query('UPDATE audit_head SET hash = $1 WHERE id = 1', [hash]);
  };
  if (isDb(q)) await q.tx(run);
  else await run(q);
}

export async function verifyAuditChain(db: Queryable): Promise<{ ok: boolean; checked: number; brokenAtSeq?: number }> {
  const { rows } = await db.query<any>('SELECT * FROM audit_log ORDER BY seq ASC');
  let prev = 'GENESIS';
  for (const r of rows) {
    const ts = (r.ts instanceof Date ? r.ts : new Date(r.ts)).toISOString();
    const expect = sha256Hex(`${prev}|${material({ ...r, ts })}`);
    if (r.prev_hash !== prev || r.hash !== expect) return { ok: false, checked: rows.length, brokenAtSeq: r.seq };
    prev = r.hash;
  }
  const head = await db.query<{ hash: string }>('SELECT hash FROM audit_head WHERE id = 1');
  if (head.rows[0]?.hash !== prev) return { ok: false, checked: rows.length, brokenAtSeq: rows.length ? rows[rows.length - 1].seq : 0 };
  return { ok: true, checked: rows.length };
}

/** Outbox for other services (the Phase 2 credential issuer will consume these). No personal data in payloads. */
export async function emit(q: Queryable, type: string, subjectId: string, payload: Record<string, unknown>) {
  await q.query('INSERT INTO domain_events (type, subject_id, payload) VALUES ($1,$2,$3::jsonb)', [type, subjectId, JSON.stringify(payload)]);
}
