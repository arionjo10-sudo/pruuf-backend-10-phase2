import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { audit, verifyAuditChain } from '../lib/audit.js';
import { badRequest } from '../lib/errors.js';
import { idempotent } from '../lib/idempotency.js';
import { normalizePhone } from '../lib/phone.js';
import * as admin from '../services/admin.js';
import * as appeals from '../services/appeals.js';
import * as assist from '../services/assist.js';
import * as sec from '../services/staffsec.js';
import * as alerts from '../services/alerts.js';
import { authHeader, idemKey, parse } from './util.js';

export function adminRoutes(app: FastifyInstance, ctx: Ctx) {
  const P = '/admin/v1';

  app.post(`${P}/login`, async (req) => {
    const b = parse(z.object({ email: z.string().email(), password: z.string().min(1).max(200) }), req.body);
    return admin.adminLogin(ctx, b.email, b.password, req.ip);
  });
  app.post(`${P}/login/mfa`, async (req) => {
    const b = parse(z.object({ challenge: z.string().min(10).max(100), code: z.string().regex(/^\d{6}$/) }), req.body);
    return sec.loginMfa(ctx, b.challenge, b.code, req.ip);
  });
  app.post(`${P}/reset`, async (req) => {
    const b = parse(z.object({ email: z.string().email().max(200), code: z.string().min(8).max(40), newPassword: z.string().min(1).max(200) }), req.body);
    return sec.useResetCode(ctx, b.email, b.code, b.newPassword, req.ip);
  });
  const any: admin.Role[] = ['reviewer', 'admin', 'auditor'];
  app.get(`${P}/me`, async (req) => sec.whoAmI(ctx, await admin.requireAdmin(ctx, authHeader(req), any, { setup: true })));
  app.post(`${P}/logout`, async (req) => sec.logout(ctx, await admin.requireAdmin(ctx, authHeader(req), any, { setup: true })));
  app.post(`${P}/password`, async (req) => {
    const a = await admin.requireAdmin(ctx, authHeader(req), any);
    const b = parse(z.object({ current: z.string().min(1).max(200), next: z.string().min(1).max(200) }), req.body);
    return sec.changePassword(ctx, a, b.current, b.next);
  });
  app.post(`${P}/mfa/start`, async (req) => sec.startMfa(ctx, await admin.requireAdmin(ctx, authHeader(req), any, { setup: true })));
  app.post(`${P}/mfa/confirm`, async (req) => {
    const a = await admin.requireAdmin(ctx, authHeader(req), any, { setup: true });
    return sec.confirmMfa(ctx, a, parse(z.object({ code: z.string().regex(/^\d{6}$/) }), req.body).code);
  });
  app.get(`${P}/alerts`, async (req) => {
    await admin.requireAdmin(ctx, authHeader(req), ['admin', 'auditor']);
    const q = parse(z.object({ resolved: z.enum(['true', 'false']).optional() }), req.query);
    return alerts.listAlerts(ctx, q.resolved === undefined ? undefined : q.resolved === 'true');
  });
  app.post(`${P}/alerts/:id/resolve`, async (req) => {
    const a = await admin.requireAdmin(ctx, authHeader(req), ['admin']);
    return alerts.acknowledgeAlert(ctx, a, parse(z.object({ id: z.string().uuid() }), req.params).id, parse(z.object({ note: z.string().min(1).max(500) }), req.body).note);
  });
  app.get(`${P}/staff`, async (req) => { await admin.requireAdmin(ctx, authHeader(req), ['admin']); return sec.listStaff(ctx); });
  app.post(`${P}/staff/:id/reset-code`, async (req) => sec.createResetCode(ctx, await admin.requireAdmin(ctx, authHeader(req), ['admin']), parse(z.object({ id: z.string().uuid() }), req.params).id));
  app.post(`${P}/staff/:id/reset-mfa`, async (req) => sec.resetMfa(ctx, await admin.requireAdmin(ctx, authHeader(req), ['admin']), parse(z.object({ id: z.string().uuid() }), req.params).id));
  app.post(`${P}/staff/:id/disable`, async (req) => {
    const a = await admin.requireAdmin(ctx, authHeader(req), ['admin']);
    return sec.disableStaff(ctx, a, parse(z.object({ id: z.string().uuid() }), req.params).id, parse(z.object({ disabled: z.boolean() }), req.body).disabled);
  });

  app.get(`${P}/funnel`, async (req) => {
    await admin.requireAdmin(ctx, authHeader(req), ['reviewer', 'admin', 'auditor']);
    return admin.funnel(ctx);
  });

  app.get(`${P}/reviews`, async (req) => {
    await admin.requireAdmin(ctx, authHeader(req), ['reviewer', 'admin']);
    const q = parse(z.object({ resolved: z.enum(['true', 'false']).optional() }), req.query);
    return { cases: await admin.listReviews(ctx, q.resolved !== 'true') };
  });

  app.get(`${P}/reviews/:id`, async (req) => {
    const a = await admin.requireAdmin(ctx, authHeader(req), ['reviewer', 'admin']);
    return admin.reviewDetail(ctx, a, parse(z.object({ id: z.string().uuid() }), req.params).id);
  });

  app.get(`${P}/evidence/:id`, async (req, reply) => {
    const a = await admin.requireAdmin(ctx, authHeader(req), ['reviewer', 'admin']);
    const { bytes, mime } = await admin.viewEvidence(ctx, a, parse(z.object({ id: z.string().uuid() }), req.params).id);
    reply.header('content-type', mime).header('cache-control', 'no-store').header('content-disposition', 'inline').header('x-content-type-options', 'nosniff');
    return reply.send(bytes);
  });

  app.post(`${P}/reviews/:id/resolve`, async (req) => {
    const a = await admin.requireAdmin(ctx, authHeader(req), ['reviewer', 'admin']);
    const id = parse(z.object({ id: z.string().uuid() }), req.params).id;
    const b = parse(z.object({ decision: z.enum(['approve', 'reject']), reasonCode: z.string().min(2).max(60), note: z.string().min(1).max(1000), ownershipChecked: z.boolean().optional() }), req.body);
    return idempotent(ctx, `${a.adminId}:resolve:${id}`, idemKey(req), b, () => admin.resolveReview(ctx, a, id, b));
  });

  app.get(`${P}/appeals`, async (req) => {
    await admin.requireAdmin(ctx, authHeader(req), ['reviewer', 'admin']);
    const q = parse(z.object({ resolved: z.enum(['true', 'false']).optional() }), req.query);
    return { appeals: await appeals.listAppeals(ctx, q.resolved !== 'true'), stats: await appeals.appealStats(ctx) };
  });
  app.get(`${P}/appeals/:id`, async (req) => {
    const a = await admin.requireAdmin(ctx, authHeader(req), ['reviewer', 'admin']);
    return appeals.appealDetail(ctx, a, parse(z.object({ id: z.string().uuid() }), req.params).id);
  });
  app.post(`${P}/appeals/:id/resolve`, async (req) => {
    const a = await admin.requireAdmin(ctx, authHeader(req), ['reviewer', 'admin']);
    const id = parse(z.object({ id: z.string().uuid() }), req.params).id;
    const b = parse(z.object({ decision: z.enum(['overturn', 'uphold']), reasonCode: z.string().min(2).max(60), note: z.string().min(1).max(1000) }), req.body);
    return idempotent(ctx, `${a.adminId}:appeal:${id}`, idemKey(req), b, () => appeals.resolveAppeal(ctx, a, id, b));
  });

  app.post(`${P}/assist`, async (req) => {
    const a = await admin.requireAdmin(ctx, authHeader(req), ['reviewer', 'admin']);
    return assist.createAssistCode(ctx, a);
  });
  app.get(`${P}/assisted`, async (req) => {
    await admin.requireAdmin(ctx, authHeader(req), ['reviewer', 'admin']);
    return assist.listAssisted(ctx);
  });

  app.get(`${P}/failures`, async (req) => {
    await admin.requireAdmin(ctx, authHeader(req), ['reviewer', 'admin']);
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(500).default(200) }), req.query);
    return admin.listFailures(ctx, q.limit);
  });
  app.get(`${P}/failures/:id`, async (req) => {
    const a = await admin.requireAdmin(ctx, authHeader(req), ['reviewer', 'admin']);
    return admin.failureDetail(ctx, a, parse(z.object({ id: z.string().uuid() }), req.params).id);
  });
  app.post(`${P}/blocks/:id/lift`, async (req) => {
    const a = await admin.requireAdmin(ctx, authHeader(req), ['admin']);
    const id = parse(z.object({ id: z.string().uuid() }), req.params).id;
    return admin.liftBlock(ctx, a, id, parse(z.object({ note: z.string().min(1).max(500) }), req.body).note);
  });

  const reasonBody = z.object({ reason: z.string().min(1).max(500) });
  app.post(`${P}/users/:userId/suspend`, async (req) => {
    const a = await admin.requireAdmin(ctx, authHeader(req), ['admin']);
    const userId = parse(z.object({ userId: z.string().regex(/^PRF-[0-9A-Z-]{14}$/) }), req.params).userId;
    return admin.suspend(ctx, a, userId, parse(reasonBody, req.body).reason);
  });
  app.post(`${P}/users/:userId/reinstate`, async (req) => {
    const a = await admin.requireAdmin(ctx, authHeader(req), ['admin']);
    const userId = parse(z.object({ userId: z.string().regex(/^PRF-[0-9A-Z-]{14}$/) }), req.params).userId;
    return admin.reinstate(ctx, a, userId, parse(reasonBody, req.body).reason);
  });

  app.post(`${P}/users/lookup`, async (req) => {
    const a = await admin.requireAdmin(ctx, authHeader(req), ['admin']);
    const b = parse(z.object({ phone: z.string().min(1).max(25) }), req.body);
    const e164 = normalizePhone(b.phone, ctx.cfg.PHONE_ALLOW_US);
    if (!e164) throw badRequest('INVALID_PHONE', ctx.cfg.PHONE_ALLOW_US ? 'Enter a valid Trinidad and Tobago or US mobile number.' : 'Enter a valid Trinidad and Tobago mobile number.');
    return admin.findUserByPhone(ctx, a, e164);
  });

  app.get(`${P}/audit`, async (req) => {
    const a = await admin.requireAdmin(ctx, authHeader(req), ['admin', 'auditor']);
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(500).default(100), before: z.coerce.number().int().optional() }), req.query);
    const rows = (
      await ctx.db.query<any>('SELECT seq, ts, actor_type, actor_id, action, subject_type, subject_id, detail, hash FROM audit_log WHERE ($2::int IS NULL OR seq < $2) ORDER BY seq DESC LIMIT $1', [q.limit, q.before ?? null])
    ).rows;
    await audit(ctx.db, { actorType: 'admin', actorId: a.adminId, action: 'admin.viewed_audit' });
    return { entries: rows };
  });

  app.get(`${P}/audit/verify`, async (req) => {
    await admin.requireAdmin(ctx, authHeader(req), ['admin', 'auditor']);
    return verifyAuditChain(ctx.db);
  });
}
