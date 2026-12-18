export type DocType = 'national_id' | 'permit' | 'passport';

/**
 * What PRUUF needs from any ID-verification provider, in PRUUF's own vocabulary.
 * Idswyft is one implementation; a different vendor means a new adapter, not a new core.
 * Null means "the provider did not tell us", and the policy engine treats that as inconclusive.
 */
export interface NormalizedIdvResult {
  providerRef: string;
  providerVersion: string;
  models: Record<string, string>;
  /** Provider's own opinion, kept as evidence only. PRUUF Core decides. */
  providerFinal: 'verified' | 'failed' | 'manual_review' | null;
  document: {
    detectedType: DocType | null;
    country: string | null;
    firstName: string | null;
    lastName: string | null;
    dateOfBirth: string | null; // ISO date
    documentNumber: string | null;
    expiryDate: string | null; // ISO date
    crossValidation: { verdict: 'PASS' | 'REVIEW' | 'FAIL' | null; score: number | null; failures: string[] };
  };
  liveness: { passed: boolean | null; score: number | null; mode: string | null };
  face: { passed: boolean | null; score: number | null; thresholdUsed: number | null };
}

export interface UploadedFile {
  bytes: Buffer;
  mime: string;
  filename: string;
}

export interface TestOptions {
  scenario?: string;
  profile?: { firstName?: string; lastName?: string; dateOfBirth?: string; documentNumber?: string; expiryDate?: string };
}

export interface IdvProvider {
  readonly name: string;
  readonly version: string;
  createSession(i: { sessionRef: string; documentType: DocType; countryCode: string; test?: TestOptions }): Promise<{ providerRef: string }>;
  submitDocument(i: { providerRef: string; side: 'front' | 'back'; documentType: DocType; countryCode: string; file: UploadedFile }): Promise<void>;
  /** complete=true means results can be fetched now. false means wait for the webhook. */
  submitLiveness(i: { providerRef: string; file: UploadedFile; metadata?: unknown }): Promise<{ complete: boolean }>;
  getResult(providerRef: string): Promise<NormalizedIdvResult | { pending: true }>;
  /** Throws on a bad signature. The payload is only used to learn which session to re-fetch. */
  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): { eventId: string; providerRef: string };
}

export class ProviderError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}
export class WebhookSignatureError extends Error {}
