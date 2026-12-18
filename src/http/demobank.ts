import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { sha256Hex } from '../lib/crypto.js';
import { userAssurance } from '../services/internal.js';
import { parse } from './util.js';

const page = fileURLToPath(new URL('../../web/bank.html', import.meta.url));

/**
 * DEMO ONLY. Coralwind Bank is fictional. It plays a relying party: a bank that sends applicants to PRUUF Verify and,
 * when they come back, asks PRUUF (in-process here; a real bank would call /internal/v1 with its service key)
 * whether that opaque user is verified. The bank never sees name, phone or document data. No account is opened.
 * Refused in production by the config loader.
 */
export function demoBankRoutes(app: FastifyInstance, ctx: Ctx) {
  for (const url of ['/bank', '/bank/apply', '/bank/decision']) {
    app.get(url, async (_req, reply) => reply.header('content-type', 'text/html; charset=utf-8').header('cache-control', 'no-cache').send(await readFile(page)));
  }

  app.get('/bank/api/decision/:userId', async (req) => {
    const { userId } = parse(z.object({ userId: z.string().regex(/^PRF-[0-9A-Z-]{14}$/) }), req.params);
    const a = await userAssurance(ctx, userId);
    const decision = a.verified ? 'approved' : a.status === 'UNDER_REVIEW' || a.status === 'IN_PROGRESS' || a.status === 'PENDING' ? 'pending' : 'declined';
    // A stable, obviously fake account number derived from the opaque id. Not a real account.
    const n = parseInt(sha256Hex(`coralwind:${userId}`).slice(0, 8), 16) % 10_000;
    return {
      bank: 'Coralwind Bank (fictional)',
      product: 'Everyday Checking',
      decision,
      identity: { verified: a.verified, assuranceLevel: a.assuranceLevel, status: a.status },
      account: decision === 'approved' ? { last4: String(n).padStart(4, '0'), balance: 0, currency: 'TTD', openedAt: new Date().toISOString() } : null,
      demo: true,
    };
  });
}
