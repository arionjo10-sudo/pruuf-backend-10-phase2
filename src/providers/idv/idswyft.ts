import { createHmac, timingSafeEqual } from 'node:crypto';
import { sha256Hex } from '../../lib/crypto.js';
import {
  ProviderError,
  WebhookSignatureError,
  type DocType,
  type IdvProvider,
  type NormalizedIdvResult,
  type UploadedFile,
} from './types.js';

/**
 * Idswyft Community Edition adapter.
 *
 * Routes, headers and statuses below come from Idswyft's published API docs (llms-full.txt, fetched 2026-12):
 *   POST /api/v2/verify/initialize                       JSON   { user_id, sandbox, verification_mode }
 *   POST /api/v2/verify/:id/front-document               multipart: document, document_type, country_code
 *   POST /api/v2/verify/:id/back-document                multipart: document, document_type
 *   POST /api/v2/verify/:id/live-capture                 multipart: selfie, liveness_metadata?
 *   GET  /api/v2/verify/:id/status                       full record
 *   Auth header X-API-Key. Webhook header X-Idswyft-Signature = HMAC-SHA256 of the raw body.
 *
 * The docs do NOT give a complete result schema, the signature encoding, or the webhook body shape. Those parts
 * are written defensively here (several key aliases, hex or base64 signatures) and anything that cannot be read
 * becomes null, which the policy engine treats as inconclusive. That fails closed, never open.
 * ACTION BEFORE PILOT: confirm every alias against the pinned Idswyft release and tighten this file.
 */
export interface IdswyftConfig {
  baseUrl: string;
  apiKey: string;
  webhookSecret: string;
  sandbox?: boolean;
  fetch?: typeof fetch;
}

const TO_IDSWYFT: Record<DocType, string> = { national_id: 'national_id', permit: 'drivers_license', passport: 'passport' };
const FROM_IDSWYFT: Record<string, DocType> = { national_id: 'national_id', drivers_license: 'permit', driver_license: 'permit', passport: 'passport' };

const get = (o: any, path: string): any => path.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o);
const first = (o: any, paths: string[]): any => {
  for (const p of paths) {
    const v = get(o, p);
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return null;
};
const num = (v: any): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const bool = (v: any): boolean | null => (typeof v === 'boolean' ? v : null);

/** ISO yyyy-mm-dd, or day-first dd.mm.yyyy and dd/mm/yyyy (the local convention). Anything else is null. */
export function toIsoDate(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return valid(m[1]!, m[2]!, m[3]!);
  m = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/);
  if (m) return valid(m[3]!, m[2]!.padStart(2, '0'), m[1]!.padStart(2, '0'));
  return null;
}
function valid(y: string, mo: string, d: string) {
  const dt = new Date(`${y}-${mo}-${d}T00:00:00Z`);
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === `${y}-${mo}-${d}` ? `${y}-${mo}-${d}` : null;
}

export class IdswyftProvider implements IdvProvider {
  readonly name = 'idswyft';
  version = 'idswyft-api-v2';
  private f: typeof fetch;
  constructor(private c: IdswyftConfig) {
    this.f = c.fetch ?? fetch;
  }

  private async call(method: 'GET' | 'POST', path: string, init: { json?: unknown; form?: FormData; idem?: string } = {}) {
    const headers: Record<string, string> = { 'x-api-key': this.c.apiKey };
    if (init.json !== undefined) headers['content-type'] = 'application/json';
    if (init.idem) headers['idempotency-key'] = init.idem;
    const res = await this.f(new URL(path, this.c.baseUrl), {
      method,
      headers,
      body: init.json !== undefined ? JSON.stringify(init.json) : init.form,
      signal: AbortSignal.timeout(30_000),
    });
    const v = res.headers.get('x-idswyft-version') ?? res.headers.get('x-api-version');
    if (v) this.version = `idswyft-${v}`;
    const text = await res.text();
    let json: any = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      /* non-JSON error body */
    }
    if (!res.ok) throw new ProviderError(`idswyft ${method} ${path} -> ${res.status} ${String(json.error?.code ?? json.code ?? '').slice(0, 60)}`, res.status);
    return json;
  }

  private form(file: UploadedFile, field: string, extra: Record<string, string>) {
    const fd = new FormData();
    fd.set(field, new Blob([new Uint8Array(file.bytes)], { type: file.mime }), file.filename);
    for (const [k, v] of Object.entries(extra)) fd.set(k, v);
    return fd;
  }

  async createSession(i: { sessionRef: string; documentType: DocType; countryCode: string }) {
    // user_id is our random session id, so no personal data is sent as an identifier.
    const j = await this.call('POST', '/api/v2/verify/initialize', {
      json: { user_id: i.sessionRef, sandbox: !!this.c.sandbox, verification_mode: 'full' },
      idem: `init-${i.sessionRef}`,
    });
    const id = j.verification_id ?? j.data?.verification_id;
    if (!id) throw new ProviderError('idswyft initialize returned no verification_id');
    return { providerRef: String(id) };
  }

  async submitDocument(i: { providerRef: string; side: 'front' | 'back'; documentType: DocType; countryCode: string; file: UploadedFile }) {
    const extra: Record<string, string> = { document_type: TO_IDSWYFT[i.documentType] };
    if (i.side === 'front') extra.country_code = i.countryCode;
    await this.call('POST', `/api/v2/verify/${encodeURIComponent(i.providerRef)}/${i.side}-document`, {
      form: this.form(i.file, 'document', extra),
      idem: `${i.side}-${i.providerRef}`,
    });
  }

  async submitLiveness(i: { providerRef: string; file: UploadedFile; metadata?: unknown }) {
    const extra: Record<string, string> = {};
    if (i.metadata !== undefined) extra.liveness_metadata = JSON.stringify(i.metadata);
    await this.call('POST', `/api/v2/verify/${encodeURIComponent(i.providerRef)}/live-capture`, {
      form: this.form(i.file, 'selfie', extra),
      idem: `live-${i.providerRef}`,
    });
    return { complete: true }; // documented as synchronous; getResult() still re-fetches the record
  }

  async getResult(ref: string): Promise<NormalizedIdvResult | { pending: true }> {
    const j = await this.call('GET', `/api/v2/verify/${encodeURIComponent(ref)}/status`);
    const status = String(first(j, ['status', 'data.status']) ?? '').toUpperCase();
    const terminal = status === 'COMPLETE' || status === 'HARD_REJECTED';
    if (!terminal) return { pending: true };

    const ocr = first(j, ['ocr_data', 'front_document.ocr_data', 'document.ocr_data', 'data.ocr_data']) ?? {};
    const cv = first(j, ['cross_validation_results', 'cross_validation', 'back_document.cross_validation_results', 'data.cross_validation_results']) ?? {};
    const lv = first(j, ['liveness_results', 'liveness', 'data.liveness_results']) ?? {};
    const fm = first(j, ['face_match_results', 'face_match', 'data.face_match_results']) ?? {};
    const finalRaw = String(first(j, ['final_result', 'result.final_result', 'data.final_result']) ?? '').toLowerCase();
    const hardRejected = status === 'HARD_REJECTED';
    const reasons: string[] = [first(j, ['failure_reason', 'reason', 'data.failure_reason'])].flat().filter(Boolean).map(String);
    const livenessFailed = reasons.some((r) => r.toUpperCase().includes('LIVENESS'));

    const verdictRaw = String(cv.verdict ?? '').toUpperCase();
    let verdict: 'PASS' | 'REVIEW' | 'FAIL' | null = verdictRaw === 'PASS' || verdictRaw === 'REVIEW' || verdictRaw === 'FAIL' ? (verdictRaw as any) : null;
    if (hardRejected && !livenessFailed) verdict = 'FAIL';

    const detected = String(first(j, ['detected_document_type', 'document_type', 'data.detected_document_type']) ?? '').toLowerCase();
    const livenessPassed = bool(first(lv, ['liveness_passed', 'passed'])) ?? (hardRejected && livenessFailed ? false : null);

    return {
      providerRef: ref,
      providerVersion: this.version,
      models: {},
      providerFinal: finalRaw === 'verified' || finalRaw === 'failed' || finalRaw === 'manual_review' ? (finalRaw as any) : null,
      document: {
        detectedType: FROM_IDSWYFT[detected] ?? null,
        country: first(ocr, ['country_code', 'country', 'issuing_country']) ?? null,
        firstName: first(ocr, ['first_name', 'given_names', 'given_name']),
        lastName: first(ocr, ['last_name', 'surname', 'family_name']),
        dateOfBirth: toIsoDate(first(ocr, ['date_of_birth', 'dob', 'birth_date'])),
        documentNumber: first(ocr, ['document_number', 'id_number', 'number']),
        expiryDate: toIsoDate(first(ocr, ['expiry_date', 'expiration_date', 'date_of_expiry', 'expires'])),
        crossValidation: { verdict, score: num(cv.score), failures: Array.isArray(cv.failures) ? cv.failures.map(String) : [] },
      },
      liveness: { passed: livenessPassed, score: num(first(lv, ['liveness_score', 'score'])), mode: first(lv, ['liveness_mode', 'mode']) },
      face: { passed: bool(fm.passed), score: num(first(fm, ['similarity_score', 'score'])), thresholdUsed: num(fm.threshold_used) },
    };
  }

  verifyWebhook(raw: Buffer, headers: Record<string, string | string[] | undefined>) {
    const sig = String(headers['x-idswyft-signature'] ?? '').trim().replace(/^sha256=/i, '');
    if (!sig) throw new WebhookSignatureError('missing signature');
    const mac = createHmac('sha256', this.c.webhookSecret).update(raw).digest();
    // The docs do not say whether the signature is hex or base64, so accept either.
    const candidates = [Buffer.from(sig.toLowerCase(), 'hex'), Buffer.from(sig, 'base64')];
    if (!candidates.some((c) => c.length === mac.length && timingSafeEqual(c, mac))) throw new WebhookSignatureError('bad signature');
    let j: any;
    try {
      j = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new WebhookSignatureError('unreadable payload');
    }
    const providerRef = first(j, ['verification_id', 'data.verification_id', 'data.id', 'id']);
    if (!providerRef) throw new WebhookSignatureError('payload names no verification');
    // Webhook ids are not documented. Fall back to a hash of the body, so an exact replay is still caught.
    return { eventId: String(first(j, ['event_id', 'id', 'data.event_id']) ?? sha256Hex(raw)), providerRef: String(providerRef) };
  }
}
