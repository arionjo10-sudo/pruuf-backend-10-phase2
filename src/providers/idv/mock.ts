import { randomInt, randomUUID } from 'node:crypto';
import { signHmacHex, safeEqual, sha256Hex } from '../../lib/crypto.js';
import {
  WebhookSignatureError,
  type DocType,
  type IdvProvider,
  type NormalizedIdvResult,
  type TestOptions,
} from './types.js';

export const MOCK_SCENARIOS = ['pass', 'expired', 'face_mismatch', 'face_reject', 'liveness_fail', 'unreadable', 'unsupported', 'duplicate'] as const;

interface MockSession {
  scenario: string;
  documentType: DocType;
  country: string;
  profile: Required<NonNullable<TestOptions['profile']>>;
  front: boolean;
  back: boolean;
  live: boolean;
  ready: boolean;
}

/**
 * Stands in for Idswyft in development, demos and tests. It decides results from a named scenario, not from the
 * images, and is refused in production by the config loader. When async, it delivers a signed webhook through
 * `sink`, so the real signature, receipt and reconciliation path runs end to end.
 */
export class MockIdvProvider implements IdvProvider {
  readonly name = 'mock';
  readonly version = 'mock-1';
  private sessions = new Map<string, MockSession>();
  private queue: string[] = [];
  sink?: (raw: string, headers: Record<string, string>) => Promise<unknown>;
  constructor(private secret: string, private async = false, private delayMs = 1200) {}

  async createSession(i: { sessionRef: string; documentType: DocType; countryCode: string; test?: TestOptions }) {
    const ref = `mock_${randomUUID()}`;
    const p = i.test?.profile ?? {};
    this.sessions.set(ref, {
      scenario: i.test?.scenario ?? 'pass',
      documentType: i.documentType,
      country: i.countryCode,
      profile: {
        firstName: p.firstName ?? 'Alex',
        lastName: p.lastName ?? 'Morgan',
        dateOfBirth: p.dateOfBirth ?? '1990-06-15',
        documentNumber: p.documentNumber ?? `TT${randomInt(1_000_000, 9_999_999)}`,
        expiryDate: p.expiryDate ?? '2031-08-21',
      },
      front: false,
      back: false,
      live: false,
      ready: false,
    });
    return { providerRef: ref };
  }
  private s(ref: string) {
    const s = this.sessions.get(ref);
    if (!s) throw new Error('unknown mock session');
    return s;
  }
  async submitDocument(i: { providerRef: string; side: 'front' | 'back' }) {
    this.s(i.providerRef)[i.side] = true;
  }
  async submitLiveness(i: { providerRef: string }) {
    const s = this.s(i.providerRef);
    s.live = true;
    if (!this.async) {
      s.ready = true;
      return { complete: true };
    }
    this.queue.push(i.providerRef);
    if (this.sink && this.delayMs >= 0) setTimeout(() => void this.deliverPending(), this.delayMs).unref();
    return { complete: false };
  }
  /** Marks queued sessions ready and posts a signed webhook for each. Tests call this directly. */
  async deliverPending() {
    const refs = this.queue.splice(0);
    for (const ref of refs) {
      this.s(ref).ready = true;
      const raw = JSON.stringify({ event: 'verification.status_changed', event_id: `evt_${randomUUID()}`, verification_id: ref });
      await this.sink?.(raw, { 'content-type': 'application/json', 'x-idswyft-signature': signHmacHex(this.secret, raw) });
    }
    return refs;
  }
  async getResult(ref: string): Promise<NormalizedIdvResult | { pending: true }> {
    const s = this.s(ref);
    if (!s.ready) return { pending: true };
    const sc = s.scenario;
    const face = sc === 'face_mismatch' ? 0.61 : sc === 'face_reject' ? 0.22 : sc === 'liveness_fail' ? null : 0.93;
    return {
      providerRef: ref,
      providerVersion: this.version,
      models: { ocr: 'mock-ocr-1', face: 'mock-face-1', liveness: 'mock-live-1' },
      providerFinal: sc === 'pass' || sc === 'duplicate' ? 'verified' : sc === 'face_mismatch' || sc === 'unreadable' ? 'manual_review' : 'failed',
      document: {
        detectedType: sc === 'unsupported' ? (null as any) : s.documentType,
        country: s.country,
        firstName: s.profile.firstName,
        lastName: s.profile.lastName,
        dateOfBirth: s.profile.dateOfBirth,
        documentNumber: sc === 'unreadable' ? null : s.profile.documentNumber,
        expiryDate: sc === 'expired' ? '2023-03-03' : s.profile.expiryDate,
        crossValidation:
          sc === 'unreadable' ? { verdict: 'REVIEW', score: 0.55, failures: ['low_ocr_confidence'] } : { verdict: 'PASS', score: 0.98, failures: [] },
      },
      liveness: { passed: sc === 'liveness_fail' ? false : true, score: sc === 'liveness_fail' ? 0.12 : 0.97, mode: 'active' },
      face: { passed: face === null ? null : face >= 0.8, score: face, thresholdUsed: 0.8 },
    };
  }
  verifyWebhook(raw: Buffer, headers: Record<string, string | string[] | undefined>) {
    const sig = String(headers['x-idswyft-signature'] ?? '');
    if (!sig || !safeEqual(sig, signHmacHex(this.secret, raw))) throw new WebhookSignatureError('bad signature');
    const j = JSON.parse(raw.toString('utf8'));
    return { eventId: String(j.event_id ?? sha256Hex(raw)), providerRef: String(j.verification_id) };
  }
}
