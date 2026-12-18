import { randomUUID } from 'node:crypto';
import type { Ctx } from '../context.js';
import { raiseAlert } from './alerts.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, forbidden, notFound, tooMany } from '../lib/errors.js';
import { sha256Hex } from '../lib/crypto.js';
import { decide, runChecks, DOCUMENT_BLOCKING_REASONS, POLICY_VERSION, type PolicyContext } from '../domain/policy.js';
import { sniffImage } from '../providers/evidence.js';
import { WebhookSignatureError, type DocType, type NormalizedIdvResult, type TestOptions } from '../providers/idv/types.js';
import type { UserSession } from './sessions.js';
import { currentVerification, startNewAttempt, transition } from './verification.js';
import { freeRetryAvailable, useFreeRetry } from './appeals.js';

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const normDocNumber = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

async function ownedIdv(ctx: Ctx, userId: string, id: string) {
  const row = (await ctx.db.query<any>('SELECT * FROM idv_sessions WHERE id = $1 AND user_id = $2', [id, userId])).rows[0];
  if (!row) throw notFound('Verification session not found');
  return row;
}

export async function startIdv(ctx: Ctx, s: UserSession, i: { documentType: DocType; test?: TestOptions }) {
  if (!ctx.cfg.supportedDocTypes.includes(i.documentType)) throw badRequest('DOCUMENT_UNSUPPORTED', 'We cannot accept this type of document.');
  if (i.test && !ctx.cfg.DEV_ENDPOINTS) throw forbidden('TEST_OPTIONS_DISABLED', 'Test options are disabled.');
  if ((await blockedDocTypes(ctx.db, s.userId)).includes(i.documentType))
    throw forbidden('DOCUMENT_BLOCKED', 'This document was declined before and can’t be used again. Choose a different one.');
  // An assisted session is on a shared branch device: no passkey there; the named staff member stands in for it.
  let dev: { binding_strength: string } | undefined = s.assistedBy ? { binding_strength: 'staff_assisted' } : undefined;
  if (!dev) {
    if (!s.deviceId) throw forbidden('DEVICE_REQUIRED', 'Set up device sign-in first.');
    const fresh = !!s.deviceAuthenticatedAt && ctx.now().getTime() - s.deviceAuthenticatedAt.getTime() <= ctx.cfg.DEVICE_AUTH_FRESH_SEC * 1000;
    if (!fresh) throw forbidden('STEP_UP_REQUIRED', 'Confirm with your device to continue.');
    dev = (await ctx.db.query<any>("SELECT binding_strength FROM devices WHERE id = $1 AND user_id = $2 AND status = 'ACTIVE'", [s.deviceId, s.userId])).rows[0];
    if (!dev) throw forbidden('DEVICE_REQUIRED', 'Set up device sign-in first.');
  }

  // An unfinished check for the same document is picked up again rather than started anew, so it is not a new attempt.
  const open = await resumable(ctx, s.userId);
  if (open) {
    if (open.documentType === i.documentType && open.nextStep !== 'processing') return { idvSessionId: open.idvSessionId, nextStep: open.nextStep, needsBack: open.needsBack, resumed: true };
    throw conflict('VERIFICATION_ACTIVE', 'You have a check in progress. Continue it where you left off.');
  }

  const since = new Date(ctx.now().getTime() - 86_400_000);
  const n = Number((await ctx.db.query<{ n: string }>('SELECT count(*) AS n FROM idv_sessions WHERE user_id = $1 AND created_at > $2', [s.userId, since])).rows[0]!.n);
  const free = await freeRetryAvailable(ctx.db, s.userId);
  if (n >= ctx.cfg.IDV_ATTEMPTS_PER_DAY && !free) throw tooMany('IDV_ATTEMPT_LIMIT', 'You have reached the daily limit. Try again tomorrow.', 86_400);

  const idvId = randomUUID();
  const country = ctx.cfg.allowedCountries[0] ?? 'TT';
  const { providerRef } = await ctx.idv.createSession({ sessionRef: idvId, documentType: i.documentType, countryCode: country, test: i.test });

  await ctx.db.tx(async (t) => {
    let cur = await currentVerification(t, s.userId);
    if (cur?.status === 'IN_PROGRESS') throw conflict('VERIFICATION_ACTIVE', 'You have a check in progress. Continue it where you left off.');
    if (!cur || ['FAILED', 'EXPIRED'].includes(cur.status)) cur = { id: await startNewAttempt(t, s.userId) };
    else if (cur.status !== 'PENDING') throw conflict('VERIFICATION_ACTIVE', 'You already have a verification in progress or completed.');
    await t.query(
      "INSERT INTO idv_sessions (id, user_id, verification_id, provider, provider_ref, document_type, country_code, status, phone_verified_at, device_id, device_binding_strength, device_authenticated_at, assisted_by) VALUES ($1,$2,$3,$4,$5,$6,$7,'CREATED',$8,$9,$10,$11,$12)",
      [idvId, s.userId, cur.id, ctx.idv.name, providerRef, i.documentType, country, s.phoneVerifiedAt, s.deviceId, dev.binding_strength, s.deviceAuthenticatedAt, s.assistedBy],
    );
    await transition(t, cur.id, 'IN_PROGRESS', { actorType: 'user', actorId: s.userId, note: s.assistedBy ? 'assisted by staff' : undefined });
    if (free) await useFreeRetry(t, s.userId);
  });
  return { idvSessionId: idvId, nextStep: 'front' as const, needsBack: i.documentType !== 'passport' };
}

/** The unfinished check a person can continue after a reload or a dropped connection, if any. */
export async function resumable(ctx: Ctx, userId: string) {
  const r = (await ctx.db.query<any>(
    `SELECT s.id, s.status, s.document_type FROM idv_sessions s JOIN verifications v ON v.id = s.verification_id
      WHERE s.user_id = $1 AND v.superseded_at IS NULL AND v.status = 'IN_PROGRESS' ORDER BY s.created_at DESC LIMIT 1`, [userId])).rows[0];
  if (!r) return null;
  return { idvSessionId: r.id as string, documentType: r.document_type as string, needsBack: r.document_type !== 'passport', nextStep: STEP_OF[r.status as string]! };
}

async function storeEvidence(ctx: Ctx, idvId: string, kind: 'document_front' | 'document_back' | 'selfie', bytes: Buffer) {
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) throw badRequest('IMAGE_SIZE', 'The image is empty or too large.');
  const mime = sniffImage(bytes);
  if (!mime) throw badRequest('IMAGE_TYPE', 'Upload a JPEG, PNG or WebP photo.');
  const { key } = await ctx.vault.put(bytes);
  await ctx.db.query('INSERT INTO evidence (id, idv_session_id, kind, storage_key, sha256, mime, size_bytes) VALUES ($1,$2,$3,$4,$5,$6,$7)', [randomUUID(), idvId, kind, key, sha256Hex(bytes), mime, bytes.length]);
  return { mime };
}

/** True when this exact image was already stored for this step: a retry after a dropped connection, not a second photo. */
async function alreadyStored(ctx: Ctx, idvId: string, kind: string, bytes: Buffer) {
  return (await ctx.db.query('SELECT 1 FROM evidence WHERE idv_session_id = $1 AND kind = $2 AND sha256 = $3', [idvId, kind, sha256Hex(bytes)])).rowCount > 0;
}
const STEP_OF: Record<string, 'front' | 'back' | 'liveness' | 'processing'> = { CREATED: 'front', AWAITING_BACK: 'back', AWAITING_LIVENESS: 'liveness', PROCESSING: 'processing', DECIDED: 'processing' };

export async function uploadDocument(ctx: Ctx, s: UserSession, idvId: string, side: 'front' | 'back', bytes: Buffer) {
  const row = await ownedIdv(ctx, s.userId, idvId);
  const needsBack = row.document_type !== 'passport';
  // Same bytes again after a lost response: answer as if it had just worked, so a weak connection costs nothing.
  if (row.status !== (side === 'front' ? 'CREATED' : 'AWAITING_BACK') && (await alreadyStored(ctx, idvId, side === 'front' ? 'document_front' : 'document_back', bytes)))
    return { nextStep: STEP_OF[row.status] as 'back' | 'liveness', repeated: true };
  if (side === 'front' && row.status !== 'CREATED') throw conflict('WRONG_STEP', 'The front of the document was already submitted.');
  if (side === 'back' && (row.status !== 'AWAITING_BACK' || !needsBack)) throw conflict('WRONG_STEP', 'The back of the document is not needed now.');

  const { mime } = await storeEvidence(ctx, idvId, side === 'front' ? 'document_front' : 'document_back', bytes);
  await ctx.idv.submitDocument({ providerRef: row.provider_ref, side, documentType: row.document_type, countryCode: row.country_code, file: { bytes, mime, filename: `${side}.${mime.split('/')[1]}` } });

  const next = side === 'front' && needsBack ? 'AWAITING_BACK' : 'AWAITING_LIVENESS';
  await ctx.db.query(`UPDATE idv_sessions SET status = $2, ${side}_at = $3 WHERE id = $1`, [idvId, next, ctx.now()]);
  await audit(ctx.db, { actorType: 'user', actorId: s.userId, action: `idv.${side}_submitted`, subjectType: 'idv_session', subjectId: idvId });
  return { nextStep: next === 'AWAITING_BACK' ? ('back' as const) : ('liveness' as const) };
}

export async function submitLiveness(ctx: Ctx, s: UserSession, idvId: string, bytes: Buffer, metadata?: unknown) {
  const row = await ownedIdv(ctx, s.userId, idvId);
  if ((row.status === 'PROCESSING' || row.status === 'DECIDED') && (await alreadyStored(ctx, idvId, 'selfie', bytes)))
    return row.status === 'DECIDED' ? decidedOutcome(ctx, row.verification_id) : ({ pending: true } as const);
  if (row.status !== 'AWAITING_LIVENESS') throw conflict('WRONG_STEP', 'Submit the document first.');
  const { mime } = await storeEvidence(ctx, idvId, 'selfie', bytes);
  // Claim the step before calling out, so a double tap cannot send two selfies to the provider.
  const claimed = await ctx.db.query("UPDATE idv_sessions SET status = 'PROCESSING', liveness_at = $2 WHERE id = $1 AND status = 'AWAITING_LIVENESS'", [idvId, ctx.now()]);
  if (!claimed.rowCount) throw conflict('WRONG_STEP', 'Already submitted.');
  const { complete } = await ctx.idv.submitLiveness({ providerRef: row.provider_ref, file: { bytes, mime, filename: `selfie.${mime.split('/')[1]}` }, metadata });
  await audit(ctx.db, { actorType: 'user', actorId: s.userId, action: 'idv.liveness_submitted', subjectType: 'idv_session', subjectId: idvId });
  if (complete) return finalizeIdv(ctx, idvId, 'api');
  return { pending: true as const };
}

export type FinalizeOutcome = { pending: true } | { pending: false; status: string; reasonCodes: string[] };

/**
 * Reconciliation. Whether we got here from the API call or from a webhook, the provider's result is fetched
 * from the provider and then judged by our own policy. The webhook is only a prompt to look. Running this
 * twice for the same session is harmless: the second run finds the session already decided.
 */
export async function finalizeIdv(ctx: Ctx, idvId: string, source: 'api' | 'webhook' | 'poll'): Promise<FinalizeOutcome> {
  const row = (await ctx.db.query<any>('SELECT * FROM idv_sessions WHERE id = $1', [idvId])).rows[0];
  if (!row) throw notFound('Verification session not found');
  if (row.status === 'DECIDED') return decidedOutcome(ctx, row.verification_id);
  if (row.status !== 'PROCESSING') return { pending: true };

  const result = await ctx.idv.getResult(row.provider_ref);
  if ('pending' in result) return { pending: true };

  const d = result.document;
  const fingerprint = d.documentNumber && d.country ? ctx.keys.hmac('doc', `${d.country.toUpperCase()}:${d.detectedType ?? row.document_type}:${normDocNumber(d.documentNumber)}`) : null;

  const out = await ctx.db.tx(async (t) => {
    const locked = (await t.query<any>('SELECT status FROM idv_sessions WHERE id = $1 FOR UPDATE', [idvId])).rows[0];
    if (locked.status === 'DECIDED') return null; // lost the race, the other writer already decided
    if (fingerprint) await t.query('SELECT pg_advisory_xact_lock(hashtext($1))', [fingerprint]);
    const holder = fingerprint
      ? (await t.query<{ user_id: string }>(
          "SELECT i.user_id FROM identities i JOIN verifications v ON v.id = i.verification_id WHERE i.doc_fingerprint = $1 AND i.user_id <> $2 AND v.superseded_at IS NULL AND v.status IN ('VERIFIED','SUSPENDED','UNDER_REVIEW') ORDER BY (v.status = 'VERIFIED') DESC LIMIT 1",
          [fingerprint, row.user_id],
        )).rows[0]
      : undefined;
    const dup = !!holder;
    // Someone else already holds this document. Either a person re-registering, or a stolen ID being tried (or used first
    // so the real owner is turned away later). Staff need to see it at once, with both accounts to compare.
    if (holder) await raiseAlert({ db: t, now: ctx.now }, 'duplicate_document', 'high', fingerprint!.slice(0, 16), { holderUserId: holder.user_id, lastAttemptByUserId: row.user_id });

    const blocked = fingerprint
      ? (await t.query('SELECT 1 FROM document_blocks WHERE user_id = $1 AND doc_fingerprint = $2 AND lifted_at IS NULL', [row.user_id, fingerprint])).rowCount > 0
      : false;

    const pctx: PolicyContext = {
      phoneVerified: !!row.phone_verified_at,
      deviceBindingStrength: row.device_binding_strength,
      requireSingleDeviceBinding: ctx.cfg.REQUIRE_SINGLE_DEVICE_BINDING,
      allowedCountries: ctx.cfg.allowedCountries,
      supportedDocTypes: ctx.cfg.supportedDocTypes,
      faceMatchThreshold: ctx.cfg.FACE_MATCH_THRESHOLD,
      faceRejectBelow: ctx.cfg.FACE_REJECT_BELOW,
      now: ctx.now(),
      duplicateDocument: dup,
      declaredDocType: row.document_type,
      blockedDocument: blocked,
    };
    const decision = decide(runChecks(result, pctx), pctx);

    for (const c of decision.checks)
      await t.query(
        'INSERT INTO check_results (verification_id, check_key, outcome, terminal, overridable, reason, detail, provider, provider_version, model_versions, policy_version) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10::jsonb,$11)',
        [row.verification_id, c.key, c.outcome, c.terminal, c.overridable, c.reason, JSON.stringify(c.detail), ctx.idv.name, result.providerVersion, JSON.stringify(result.models), POLICY_VERSION],
      );

    // Keep identity data only for people who are, or may become, verified. Failed attempts keep none.
    if (decision.status !== 'FAILED') await saveIdentity(ctx, t, row, result, fingerprint);

    const now = ctx.now();
    const patch: Record<string, unknown> = { policy_version: POLICY_VERSION, device_binding_strength: row.device_binding_strength, overridable: decision.overridable };
    if (decision.status === 'VERIFIED') {
      const maxMs = ctx.cfg.VERIFICATION_MAX_AGE_DAYS * 86_400_000;
      const docExp = d.expiryDate ? new Date(`${d.expiryDate}T23:59:59Z`).getTime() : Infinity;
      Object.assign(patch, { assurance_level: decision.assuranceLevel, decision_basis: 'automated', decided_at: now, verified_at: now, expires_at: new Date(Math.min(now.getTime() + maxMs, docExp)) });
    } else if (decision.status === 'FAILED') Object.assign(patch, { decision_basis: 'automated', decided_at: now });

    await transition(t, row.verification_id, decision.status, { actorType: source === 'webhook' ? 'provider' : 'system', reasonCodes: decision.reasonCodes, patch });
    if (decision.status === 'UNDER_REVIEW')
      await t.query('INSERT INTO review_cases (id, verification_id, reason_codes, overridable, holder_user_id) VALUES ($1,$2,$3::jsonb,$4,$5)', [randomUUID(), row.verification_id, JSON.stringify(decision.reasonCodes), decision.overridable, holder?.user_id ?? null]);
    if (decision.status !== 'UNDER_REVIEW') await scheduleEvidenceDeletion(ctx, t, idvId);
    if (decision.status === 'FAILED') {
      const why = decision.reasonCodes.find((c) => DOCUMENT_BLOCKING_REASONS.has(c));
      if (why) await blockDocument(t, { userId: row.user_id, documentType: row.document_type, fingerprint, reason: why, verificationId: row.verification_id });
    }

    await t.query("UPDATE idv_sessions SET status = 'DECIDED', finalized_at = $2 WHERE id = $1", [idvId, now]);
    await audit(t, { actorType: source === 'webhook' ? 'provider' : 'system', action: 'idv.finalized', subjectType: 'idv_session', subjectId: idvId, detail: { source, status: decision.status, providerFinal: result.providerFinal } });
    return { status: decision.status, reasonCodes: decision.reasonCodes };
  });
  return out ? { pending: false, ...out } : decidedOutcome(ctx, row.verification_id);
}

/** Stops this person from using the same document again. The fingerprint is a keyed hash, never the number. */
export async function blockDocument(t: { query: Ctx['db']['query'] }, b: { userId: string; documentType: string; fingerprint: string | null; reason: string; verificationId: string }) {
  const exists = (await t.query('SELECT 1 FROM document_blocks WHERE user_id = $1 AND document_type = $2 AND lifted_at IS NULL', [b.userId, b.documentType])).rowCount;
  if (exists) return;
  const id = randomUUID();
  await t.query('INSERT INTO document_blocks (id, user_id, document_type, doc_fingerprint, reason_code, verification_id) VALUES ($1,$2,$3,$4,$5,$6)', [id, b.userId, b.documentType, b.fingerprint, b.reason, b.verificationId]);
  await audit(t as any, { actorType: 'system', action: 'document.blocked', subjectType: 'user', subjectId: b.userId, detail: { documentType: b.documentType, reason: b.reason, blockId: id } });
}

export async function blockedDocTypes(q: { query: Ctx['db']['query'] }, userId: string) {
  const { rows } = await q.query<any>('SELECT document_type, reason_code FROM document_blocks WHERE user_id = $1 AND lifted_at IS NULL', [userId]);
  return rows.map((r) => r.document_type as string);
}

async function decidedOutcome(ctx: Ctx, verificationId: string): Promise<FinalizeOutcome> {
  const v = (await ctx.db.query<any>('SELECT status, reason_codes FROM verifications WHERE id = $1', [verificationId])).rows[0];
  return { pending: false, status: v.status, reasonCodes: v.reason_codes ?? [] };
}

async function saveIdentity(ctx: Ctx, t: { query: Ctx['db']['query'] }, row: any, r: NormalizedIdvResult, fingerprint: string | null) {
  const d = r.document;
  const payload = { firstName: d.firstName, lastName: d.lastName, dateOfBirth: d.dateOfBirth, documentNumber: d.documentNumber, expiryDate: d.expiryDate, country: d.country, type: d.detectedType };
  await t.query('INSERT INTO identities (verification_id, user_id, payload_enc, document_type, document_country, doc_fingerprint, doc_expiry) VALUES ($1,$2,$3,$4,$5,$6,$7)', [
    row.verification_id,
    row.user_id,
    ctx.keys.encryptJson(payload, `identity:${row.verification_id}`),
    d.detectedType,
    d.country,
    fingerprint,
    d.expiryDate,
  ]);
}

export async function scheduleEvidenceDeletion(ctx: Ctx, t: { query: Ctx['db']['query'] }, idvId: string) {
  const when = new Date(ctx.now().getTime() + ctx.cfg.EVIDENCE_RETENTION_DAYS * 86_400_000);
  await t.query('UPDATE evidence SET delete_after = $2 WHERE idv_session_id = $1 AND delete_after IS NULL', [idvId, when]);
}

/** Deletes evidence whose retention period is over: the encrypted file first, then the row's pointer. */
export async function purgeEvidence(ctx: Ctx): Promise<number> {
  const { rows } = await ctx.db.query<any>('SELECT id, storage_key FROM evidence WHERE deleted_at IS NULL AND delete_after IS NOT NULL AND delete_after <= $1 LIMIT 200', [ctx.now()]);
  for (const r of rows) {
    await ctx.vault.del(r.storage_key);
    await ctx.db.query("UPDATE evidence SET deleted_at = $2, storage_key = 'deleted' WHERE id = $1", [r.id, ctx.now()]);
  }
  if (rows.length) await audit(ctx.db, { actorType: 'system', action: 'evidence.purged', detail: { count: rows.length } });
  return rows.length;
}

/**
 * Provider callback. Order matters: authenticate the raw bytes, record the event id so replays do nothing,
 * then re-fetch the result from the provider. Nothing in the payload decides the outcome.
 */
export async function handleWebhook(ctx: Ctx, raw: Buffer, headers: Record<string, string | string[] | undefined>) {
  let ev;
  try {
    ev = ctx.idv.verifyWebhook(raw, headers);
  } catch (e) {
    if (e instanceof WebhookSignatureError) {
      await audit(ctx.db, { actorType: 'provider', action: 'webhook.rejected', detail: { reason: e.message } });
      throw forbidden('BAD_SIGNATURE', 'Signature check failed.');
    }
    throw e;
  }
  const fresh = await ctx.db.query('INSERT INTO webhook_receipts (provider, event_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [ctx.idv.name, ev.eventId]);
  if (!fresh.rowCount) return { duplicate: true as const };
  const row = (await ctx.db.query<{ id: string }>('SELECT id FROM idv_sessions WHERE provider = $1 AND provider_ref = $2', [ctx.idv.name, ev.providerRef])).rows[0];
  if (!row) {
    await audit(ctx.db, { actorType: 'provider', action: 'webhook.unknown_session', detail: { eventId: ev.eventId } });
    return { ignored: true as const };
  }
  const out = await finalizeIdv(ctx, row.id, 'webhook');
  return { processed: true as const, pending: out.pending };
}

/** Safety net for lost webhooks: finalize sessions stuck in PROCESSING. Run on a timer. */
export async function reconcileStuck(ctx: Ctx, olderThanSec = 60): Promise<number> {
  const cutoff = new Date(ctx.now().getTime() - olderThanSec * 1000);
  const { rows } = await ctx.db.query<{ id: string }>("SELECT id FROM idv_sessions WHERE status = 'PROCESSING' AND liveness_at <= $1 LIMIT 50", [cutoff]);
  let n = 0;
  for (const r of rows) {
    try {
      const o = await finalizeIdv(ctx, r.id, 'poll');
      if (!o.pending) n++;
    } catch {
      /* provider unavailable, retry next tick */
    }
  }
  return n;
}
