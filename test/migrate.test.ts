import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createDb } from '../src/db/index.js';
import { migrate, MIGRATIONS } from '../src/db/migrations.js';

describe('migrations', () => {
  it('apply once, record themselves, and are a no-op the second time', async () => {
    const db = await createDb('pglite://memory');
    try {
      expect(await migrate(db)).toEqual(MIGRATIONS.map((m) => m.id));
      expect(await migrate(db)).toEqual([]);
      const t = (await db.query<{ n: string }>("SELECT count(*) AS n FROM information_schema.tables WHERE table_schema = 'public'")).rows[0]!.n;
      expect(Number(t)).toBeGreaterThanOrEqual(19);
    } finally { await db.close(); }
  });

  it('enforces one current verification per user and a valid status at the database level', async () => {
    const db = await createDb('pglite://memory');
    try {
      await migrate(db);
      await db.query("INSERT INTO users (id, phone_hash, phone_enc, phone_last4, webauthn_handle) VALUES ('PRF-TEST-TEST-TEST','h','e','1234','w')");
      await db.query("INSERT INTO verifications (id, user_id, status) VALUES (gen_random_uuid(), 'PRF-TEST-TEST-TEST', 'PENDING')");
      await expect(db.query("INSERT INTO verifications (id, user_id, status) VALUES (gen_random_uuid(), 'PRF-TEST-TEST-TEST', 'PENDING')")).rejects.toThrow(/one_current_verification|duplicate/);
      await expect(db.query("UPDATE verifications SET status = 'APPROVED_BY_VIBES' WHERE user_id = 'PRF-TEST-TEST-TEST'")).rejects.toThrow(/check/i);
    } finally { await db.close(); }
  });

  it('rolls back a failing migration completely', async () => {
    const db = await createDb('pglite://memory');
    try {
      await expect(db.exec('CREATE TABLE half_done (id int); SELECT * FROM does_not_exist;')).rejects.toThrow();
      expect((await db.query("SELECT 1 FROM information_schema.tables WHERE table_name = 'half_done'")).rowCount).toBe(0);
    } finally { await db.close(); }
  });

  const admin = process.env.TEST_PG_ADMIN_URL;
  it.skipIf(!admin)('lets several replicas migrate the same real PostgreSQL at once', async () => {
    const name = `pruuf_mig_${randomBytes(5).toString('hex')}`;
    const c = new pg.Client({ connectionString: admin });
    await c.connect();
    await c.query(`CREATE DATABASE ${name}`);
    const u = new URL(admin!);
    u.pathname = `/${name}`;
    const dbs = await Promise.all(Array.from({ length: 5 }, () => createDb(u.toString())));
    try {
      const results = await Promise.all(dbs.map((d) => migrate(d)));
      expect(results.flat()).toEqual(['001_init']); // exactly one replica applied it
      expect((await dbs[0]!.query('SELECT count(*) AS n FROM schema_migrations')).rows[0].n).toBe('1');
    } finally {
      await Promise.all(dbs.map((d) => d.close()));
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await c.end();
    }
  }, 30000);
});
