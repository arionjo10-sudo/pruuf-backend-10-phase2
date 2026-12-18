import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import { ZodError } from 'zod';
import type { Ctx } from './context.js';
import { AppError, tooMany } from './lib/errors.js';
import { IllegalTransition } from './domain/lifecycle.js';
import { hit } from './lib/kv.js';
import { citizenRoutes } from './http/citizen.js';
import { adminRoutes } from './http/admin.js';
import { internalRoutes } from './http/internal.js';
import { miscRoutes } from './http/misc.js';
import { webRoutes } from './http/web.js';
import { demoBankRoutes } from './http/demobank.js';

export async function buildApp(ctx: Ctx) {
  const app = Fastify({
    logger: ctx.cfg.NODE_ENV === 'test' ? false : { level: ctx.cfg.LOG_LEVEL, redact: ['req.headers.authorization', 'req.headers["x-idswyft-signature"]'] },
    trustProxy: ctx.cfg.TRUST_PROXY,
    bodyLimit: 128 * 1024,
    genReqId: () => crypto.randomUUID(),
  });

  await app.register(helmet, {
    // Scripts only from this server. Fonts come from Google (disclosed in the privacy notice); styles may be inline.
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"], scriptSrc: ["'self'"], objectSrc: ["'none'"], baseUri: ["'none'"], formAction: ["'self'"], frameAncestors: ["'none'"],
        styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'], fontSrc: ["'self'", 'https://fonts.gstatic.com'],
        imgSrc: ["'self'", 'data:', 'blob:'], connectSrc: ["'self'"], upgradeInsecureRequests: ctx.cfg.isProd ? [] : null,
      },
    },
    referrerPolicy: { policy: 'no-referrer' },
    crossOriginResourcePolicy: { policy: 'same-site' },
  });
  await app.register(cors, { origin: ctx.cfg.allowedOrigins, methods: ['GET', 'POST'], allowedHeaders: ['authorization', 'content-type', 'idempotency-key'], maxAge: 600 });
  await app.register(multipart, { limits: { fileSize: 8 * 1024 * 1024, files: 1, fields: 5 } });

  app.addHook('onRequest', async (req, reply) => {
    reply.header('x-request-id', req.id);
    reply.header('permissions-policy', 'camera=(self), microphone=(), geolocation=(), payment=(), usb=()');
    // API answers hold personal data and tokens: never let a browser or proxy keep them.
    if (req.url.startsWith('/v1/') || req.url.startsWith('/admin/v1/') || req.url.startsWith('/internal/')) reply.header('cache-control', 'no-store');
    if (req.url.startsWith('/healthz') || req.url.startsWith('/readyz')) return;
    const r = await hit(ctx.kv, `rl:ip:${req.ip}`, ctx.cfg.IP_REQUESTS_PER_MINUTE, 60);
    if (!r.allowed) throw tooMany('RATE_LIMITED', 'Too many requests. Slow down.', r.retryAfter);
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof AppError) {
      if (err.retryAfter) reply.header('retry-after', String(err.retryAfter));
      return reply.code(err.status).send({ error: { code: err.code, message: err.message, requestId: req.id, ...err.extra } });
    }
    if (err instanceof IllegalTransition) return reply.code(409).send({ error: { code: 'ILLEGAL_STATE', message: 'This action is not possible in the record’s current state.', requestId: req.id } });
    if (err instanceof ZodError) return reply.code(400).send({ error: { code: 'VALIDATION', message: 'The request is not valid.', requestId: req.id } });
    if (err.code === 'FST_REQ_FILE_TOO_LARGE' || err.code === 'FST_FILES_LIMIT') return reply.code(413).send({ error: { code: 'IMAGE_SIZE', message: 'The image is too large.', requestId: req.id } });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: { code: String(err.code ?? 'BAD_REQUEST'), message: 'The request could not be processed.', requestId: req.id } });
    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send({ error: { code: 'INTERNAL', message: 'Something went wrong on our side.', requestId: req.id } });
  });
  app.setNotFoundHandler((req, reply) => reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Not found', requestId: req.id } }));

  citizenRoutes(app, ctx);
  adminRoutes(app, ctx);
  internalRoutes(app, ctx);
  miscRoutes(app, ctx);
  if (ctx.cfg.SERVE_WEB) webRoutes(app);
  if (ctx.cfg.DEMO_BANK) demoBankRoutes(app, ctx);
  return app;
}
