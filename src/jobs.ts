import { randomUUID } from 'node:crypto';
import type { Ctx } from './context.js';
import { expireDue } from './services/verification.js';
import { purgeEvidence, reconcileStuck } from './services/idv.js';

const instance = randomUUID();

/**
 * Background work on timers. Each job takes a short lease in the key-value store first, so running several
 * copies of the API does not run a job several times. Errors are logged and the next tick retries.
 */
export function startJobs(ctx: Ctx, log: { error: (o: unknown, m?: string) => void } = console) {
  const jobs: { name: string; everySec: number; run: () => Promise<unknown> }[] = [
    { name: 'expire', everySec: 60, run: () => expireDue(ctx) },
    { name: 'reconcile', everySec: 30, run: () => reconcileStuck(ctx, 60) },
    { name: 'purge-evidence', everySec: 600, run: () => purgeEvidence(ctx) },
    {
      name: 'housekeeping',
      everySec: 3600,
      run: async () => {
        await ctx.db.query("DELETE FROM idempotency_keys WHERE created_at < now() - interval '7 days'");
        await ctx.db.query("DELETE FROM webhook_receipts WHERE received_at < now() - interval '30 days'");
        await ctx.db.query('DELETE FROM user_sessions WHERE expires_at < now() - interval \'1 day\'');
        await ctx.db.query('DELETE FROM admin_sessions WHERE expires_at < now() - interval \'1 day\'');
      },
    },
  ];
  const timers = jobs.map((j) => {
    const t = setInterval(async () => {
      try {
        if (!(await ctx.kv.setNx(`job:${j.name}`, instance, Math.max(5, Math.floor(j.everySec * 0.8))))) return;
        await j.run();
      } catch (e) {
        log.error({ err: e, job: j.name }, 'job failed');
      }
    }, j.everySec * 1000);
    t.unref();
    return t;
  });
  return () => timers.forEach(clearInterval);
}
