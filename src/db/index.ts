import pg from 'pg';
import { PGlite } from '@electric-sql/pglite';

export interface QueryResult<T> {
  rows: T[];
  rowCount: number;
}
export interface Queryable {
  query<T = any>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
}
export interface Db extends Queryable {
  kind: 'pg' | 'pglite';
  /** Runs fn in a transaction. Rolls back if fn throws. */
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  /** Multi-statement SQL without parameters, run atomically. For migrations. */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

export const isDb = (q: Queryable): q is Db => typeof (q as Db).tx === 'function';

/**
 * PostgreSQL in production. `pglite://memory` or `pglite://./path` runs real PostgreSQL
 * compiled to WASM in-process, which is what the tests and zero-setup local runs use.
 */
export async function createDb(url: string): Promise<Db> {
  if (url.startsWith('pglite://')) {
    const target = url.slice('pglite://'.length);
    const lite = new PGlite(target === 'memory' ? undefined : target);
    await lite.waitReady;
    const wrap = (c: { query: PGlite['query'] }): Queryable => ({
      async query(sql, params) {
        const r: any = await c.query(sql, params as any[]);
        // PGlite reports affectedRows 0 for SELECT, so take the larger of the two to match node-postgres.
        return { rows: r.rows, rowCount: Math.max(r.affectedRows ?? 0, r.rows.length) };
      },
    });
    return {
      kind: 'pglite',
      ...wrap(lite),
      tx: (fn) => lite.transaction((t) => fn(wrap(t as any))),
      exec: (sql) => lite.transaction(async (t) => void (await t.exec(sql))),
      close: () => lite.close(),
    };
  }
  const pool = new pg.Pool({ connectionString: url, max: 10, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000 });
  const q = (c: pg.Pool | pg.PoolClient): Queryable => ({
    async query(sql, params) {
      const r = await c.query(sql, params as any[]);
      return { rows: r.rows, rowCount: r.rowCount ?? 0 };
    },
  });
  return {
    kind: 'pg',
    ...q(pool),
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const out = await fn(q(c));
        await c.query('COMMIT');
        return out;
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    },
    async exec(sql) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(sql);
        await c.query('COMMIT');
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        c.release();
      }
    },
    close: () => pool.end(),
  };
}
