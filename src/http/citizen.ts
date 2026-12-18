import type { FastifyInstance } from 'fastify';
import '@fastify/multipart';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { badRequest, notFound } from '../lib/errors.js';
import { idempotent } from '../lib/idempotency.js';
import { openAppeal } from '../services/appeals.js';
import { peekAssistCode } from '../services/assist.js';
import { requestOtp, verifyOtp, NOTICE_VERSION } from '../services/phone.js';
import { requireSession, revokeSession } from '../services/sessions.js';
import * as devices from '../services/devices.js';
import { blockedDocTypes, finalizeIdv, startIdv, submitLiveness, uploadDocument, MAX_IMAGE_BYTES , resumable } from '../services/idv.js';
import { citizenStatus } from '../services/verification.js';
import { audit } from '../lib/audit.js';
import { authHeader, idemKey, parse } from './util.js';

const DocType = z.enum(['national_id', 'permit', 'passport']);

export function citizenRoutes(app: FastifyInstance, ctx: Ctx) {
  /** What the privacy notice needs to say that depends on this server's settings. Public, no personal data. */
  app.get('/v1/notice', async () => ({ version: NOTICE_VERSION, evidenceRetentionDays: ctx.cfg.EVIDENCE_RETENTION_DAYS }));

  /** Who is helping, shown on the welcome screen before the person signs in. Display name only. */
  app.get('/v1/assist/:code', async (req) => {
    const p = parse(z.object({ code: z.string().min(4).max(20) }), req.params);
    const r = await peekAssistCode(ctx, p.code);
    return { staffName: r.staffName, expiresAt: r.expiresAt };
  });

  app.post('/v1/auth/otp/request', async (req) => {
    const b = parse(z.object({ phone: z.string().min(1).max(25), consent: z.boolean(), noticeVersion: z.string().max(60).optional() }), req.body);
    return requestOtp(ctx, { ...b, ip: req.ip });
  });

  app.post('/v1/auth/otp/verify', async (req) => {
    const b = parse(z.object({ challengeId: z.string().uuid(), code: z.string().length(6), assistCode: z.string().min(4).max(20).optional() }), req.body);
    const r = await verifyOtp(ctx, b);
    // The status is returned so the app can route a returning user straight to the right screen.
    return { ...r, status: await citizenStatus(ctx, r.userId) };
  });

  app.post('/v1/auth/logout', async (req) => {
    const s = await requireSession(ctx, authHeader(req));
    await revokeSession(ctx, s.tokenHash);
    return { ok: true };
  });

  app.get('/v1/me', async (req) => {
    const s = await requireSession(ctx, authHeader(req));
    const helper = s.assistedBy ? (await ctx.db.query<any>('SELECT name FROM admin_users WHERE id = $1', [s.assistedBy])).rows[0]?.name ?? 'Staff' : null;
    return { userId: s.userId, assisted: helper ? { staffName: helper } : null, status: await citizenStatus(ctx, s.userId), devices: await devices.listDevices(ctx, s.userId), deviceSignedIn: !!s.deviceAuthenticatedAt, blockedDocuments: await blockedDocTypes(ctx.db, s.userId) };
  });

  app.post('/v1/devices/register/options', async (req) => devices.registrationOptions(ctx, await requireSession(ctx, authHeader(req))));
  app.post('/v1/devices/register/verify', async (req) => {
    const s = await requireSession(ctx, authHeader(req));
    const b = parse(z.object({ response: z.looseObject({ id: z.string(), rawId: z.string(), type: z.literal('public-key'), response: z.looseObject({}) }) }), req.body);
    return devices.verifyRegistration(ctx, s, b.response as any);
  });
  app.post('/v1/devices/auth/options', async (req) => devices.authenticationOptions(ctx, await requireSession(ctx, authHeader(req))));
  app.post('/v1/devices/auth/verify', async (req) => {
    const s = await requireSession(ctx, authHeader(req));
    const b = parse(z.object({ response: z.looseObject({ id: z.string(), rawId: z.string(), type: z.literal('public-key'), response: z.looseObject({}) }) }), req.body);
    return devices.verifyAuthentication(ctx, s, b.response as any);
  });

  app.post('/v1/verification/start', async (req) => {
    const s = await requireSession(ctx, authHeader(req));
    const b = parse(
      z.object({
        documentType: DocType,
        test: z.object({ scenario: z.string().max(40).optional(), profile: z.object({ firstName: z.string().optional(), lastName: z.string().optional(), dateOfBirth: z.string().optional(), expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), documentNumber: z.string().optional() }).optional() }).optional(),
      }),
      req.body,
    );
    return idempotent(ctx, `${s.userId}:start`, idemKey(req), b, () => startIdv(ctx, s, b));
  });

  /** Reads one image from a multipart body. The type is decided from the bytes later, not from this header. */
  async function readImage(req: import('fastify').FastifyRequest): Promise<{ bytes: Buffer; fields: Record<string, string> }> {
    const part = await req.file({ limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 5 } });
    if (!part) throw badRequest('IMAGE_REQUIRED', 'Attach a photo in the "file" field.');
    const bytes = await part.toBuffer(); // throws if over the size limit
    const fields: Record<string, string> = {};
    for (const [k, v] of Object.entries(part.fields as Record<string, any>)) if (k !== 'file' && v && !Array.isArray(v) && v.value !== undefined) fields[k] = String(v.value);
    return { bytes, fields };
  }

  app.post('/v1/verification/:id/document/:side', async (req) => {
    const s = await requireSession(ctx, authHeader(req));
    const p = parse(z.object({ id: z.string().uuid(), side: z.enum(['front', 'back']) }), req.params);
    const { bytes } = await readImage(req);
    return uploadDocument(ctx, s, p.id, p.side, bytes);
  });

  app.post('/v1/verification/:id/liveness', async (req) => {
    const s = await requireSession(ctx, authHeader(req));
    const p = parse(z.object({ id: z.string().uuid() }), req.params);
    const { bytes, fields } = await readImage(req);
    let meta: unknown;
    if (fields.metadata) {
      try {
        meta = JSON.parse(fields.metadata);
      } catch {
        throw badRequest('BAD_METADATA', 'metadata must be JSON.');
      }
    }
    const r = await submitLiveness(ctx, s, p.id, bytes, meta);
    return 'pending' in r && r.pending ? { pending: true } : { pending: false, status: await citizenStatus(ctx, s.userId) };
  });

  /** Polling endpoint. If the result is ready but the webhook has not landed yet, this pulls it. */
  app.get('/v1/verification/:id', async (req) => {
    const s = await requireSession(ctx, authHeader(req));
    const p = parse(z.object({ id: z.string().uuid() }), req.params);
    const row = (await ctx.db.query<any>('SELECT status FROM idv_sessions WHERE id = $1 AND user_id = $2', [p.id, s.userId])).rows[0];
    if (!row) throw notFound('Verification session not found');
    if (row.status === 'PROCESSING') await finalizeIdv(ctx, p.id, 'poll').catch(() => undefined);
    return { session: (await ctx.db.query<any>('SELECT status FROM idv_sessions WHERE id = $1', [p.id])).rows[0].status, status: await citizenStatus(ctx, s.userId) };
  });

  /** Ask a person to look again at a failed attempt. One appeal per attempt. */
  app.post('/v1/verification/appeal', async (req) => {
    const s = await requireSession(ctx, authHeader(req));
    const b = parse(z.object({ note: z.string().max(500).optional() }), req.body ?? {});
    return openAppeal(ctx, s.userId, b.note);
  });

  /** The unfinished check to continue after a reload or dropped connection, or null. */
  app.get('/v1/verification/current', async (req) => ({ current: await resumable(ctx, (await requireSession(ctx, authHeader(req))).userId) }));

  app.get('/v1/verification/status', async (req) => citizenStatus(ctx, (await requireSession(ctx, authHeader(req))).userId));

  /** Right-to-erasure hook: removes stored evidence now. The decision record and audit trail remain. */
  app.post('/v1/me/evidence/delete', async (req) => {
    const s = await requireSession(ctx, authHeader(req));
    const rows = (await ctx.db.query<any>("SELECT e.id, e.storage_key FROM evidence e JOIN idv_sessions i ON i.id = e.idv_session_id WHERE i.user_id = $1 AND e.deleted_at IS NULL", [s.userId])).rows;
    for (const r of rows) {
      await ctx.vault.del(r.storage_key);
      await ctx.db.query("UPDATE evidence SET deleted_at = now(), storage_key = 'deleted' WHERE id = $1", [r.id]);
    }
    await audit(ctx.db, { actorType: 'user', actorId: s.userId, action: 'evidence.deleted_by_user', subjectType: 'user', subjectId: s.userId, detail: { count: rows.length } });
    return { deleted: rows.length };
  });
}
