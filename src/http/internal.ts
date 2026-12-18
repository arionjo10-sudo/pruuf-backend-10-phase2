import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { eventsSince, requireService, userAssurance } from '../services/internal.js';
import { authHeader, parse } from './util.js';

/** Server-to-server read API. This is the Phase 2 seam. It never returns personal identity fields. */
export function internalRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/internal/v1/users/:userId/assurance', async (req) => {
    requireService(ctx, authHeader(req));
    return userAssurance(ctx, parse(z.object({ userId: z.string().regex(/^PRF-[0-9A-Z-]{14}$/) }), req.params).userId);
  });
  app.get('/internal/v1/events', async (req) => {
    requireService(ctx, authHeader(req));
    const q = parse(z.object({ after: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(500).default(100) }), req.query);
    return eventsSince(ctx, q.after, q.limit);
  });
}
