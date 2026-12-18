import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { ConsoleSmsGateway } from '../providers/sms.js';
import { MockIdvProvider } from '../providers/idv/mock.js';
import { normalizePhone } from '../lib/phone.js';
import { notFound } from '../lib/errors.js';
import { handleWebhook } from '../services/idv.js';
import { authHeader, parse } from './util.js';
import { requireSession } from '../services/sessions.js';
import { audit } from '../lib/audit.js';
import { randomUUID } from 'node:crypto';
import { DEV_STAFF, DEV_STAFF_PASSWORD } from '../devseed.js';
import { POLICY_VERSION } from '../domain/policy.js';

export function miscRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/healthz', async () => ({ ok: true }));
  app.get('/readyz', async (_req, reply) => {
    try {
      await ctx.db.query('SELECT 1');
      const kv = await ctx.kv.ping();
      if (!kv) throw new Error('kv');
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });

  /**
   * Provider webhook. It lives in its own encapsulated scope because the signature is computed over the exact
   * bytes sent, so this scope parses JSON as a raw Buffer instead of an object.
   */
  app.register(async (scope) => {
    scope.removeContentTypeParser('application/json');
    scope.addContentTypeParser('application/json', { parseAs: 'buffer', bodyLimit: 256 * 1024 }, (_req, body, done) => done(null, body));
    scope.post('/v1/webhooks/idv', async (req) => {
      const raw = req.body as Buffer;
      if (!Buffer.isBuffer(raw)) throw notFound();
      return handleWebhook(ctx, raw, req.headers);
    });
  });

  if (ctx.cfg.DEV_ENDPOINTS) {
    /** Development only (refused in production by the config loader). Lets a test client read the code a phone would get. */
    app.get('/dev/info', async () => ({
      dev: true,
      mockIdv: ctx.idv instanceof MockIdvProvider,
      scenarios: ['pass', 'face_mismatch', 'face_reject', 'liveness_fail', 'expired', 'unreadable', 'unsupported', 'duplicate'],
      demoStaff: ctx.cfg.DEV_SEED_ADMINS ? DEV_STAFF.map((s) => ({ email: s.email, role: s.role, password: DEV_STAFF_PASSWORD })) : [],
    }));
    /** Development only: what the sandbox is running, for the activity panel beside the citizen app. */
    app.get('/health', async () => ({ status: 'ok', mode: 'sandbox', policy: POLICY_VERSION.replace('pruuf-policy-', ''), provider: ctx.cfg.IDV_PROVIDER, phone: ctx.cfg.PHONE_PROVIDER }));
    /** Development only: puts the signed-in user back at the start so the whole flow, document check included, runs again. */
    app.post('/dev/restart', async (req) => {
      const sess = await requireSession(ctx, authHeader(req));
      await ctx.db.tx(async (t) => {
        await t.query('UPDATE verifications SET superseded_at = now() WHERE user_id = $1 AND superseded_at IS NULL', [sess.userId]);
        await t.query("INSERT INTO verifications (id, user_id, status) VALUES ($1,$2,'PENDING')", [randomUUID(), sess.userId]);
        await audit(t, { actorType: 'user', actorId: sess.userId, action: 'dev.restart', subjectType: 'user', subjectId: sess.userId });
      });
      return { ok: true };
    });
    app.get('/dev/sms', async (req) => {
      const q = parse(z.object({ phone: z.string() }), req.query);
      const e164 = normalizePhone(q.phone, ctx.cfg.PHONE_ALLOW_US);
      if (!(ctx.sms instanceof ConsoleSmsGateway) || !e164) throw notFound();
      const m = ctx.sms.last(e164);
      if (!m) throw notFound('No message sent to that number');
      return { to: m.to, body: m.body, code: ctx.sms.codeFor(e164) ?? null, at: m.at };
    });
    app.post('/dev/idv/deliver', async () => {
      if (!(ctx.idv instanceof MockIdvProvider)) throw notFound();
      return { delivered: (await ctx.idv.deliverPending()).length };
    });
  }
}
