import { buildApp } from './app.js';
import { buildContext, closeContext } from './bootstrap.js';
import { loadConfig } from './config.js';
import { startJobs } from './jobs.js';
import { MockIdvProvider } from './providers/idv/mock.js';
import { seedDevStaff } from './devseed.js';

let cfg: ReturnType<typeof loadConfig>;
try {
  cfg = loadConfig();
} catch (e) {
  // A misconfiguration is an operator problem, not a crash: say what is wrong and stop.
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
const ctx = await buildContext(cfg);
if (cfg.DEV_SEED_ADMINS) await seedDevStaff(ctx);
const app = await buildApp(ctx);

// With the mock provider in async mode, deliver its signed webhooks through the real HTTP route.
if (ctx.idv instanceof MockIdvProvider) {
  ctx.idv.sink = (raw, headers) => app.inject({ method: 'POST', url: '/v1/webhooks/idv', headers, payload: raw });
}

const stopJobs = startJobs(ctx, app.log);
await app.listen({ host: cfg.HOST, port: cfg.PORT });

let closing = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    if (closing) return;
    closing = true;
    app.log.info({ sig }, 'shutting down');
    stopJobs();
    await app.close();
    await closeContext(ctx);
    process.exit(0);
  });
}
