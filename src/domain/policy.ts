import type { NormalizedIdvResult } from '../providers/idv/types.js';

export const POLICY_VERSION = 'pruuf-policy-1.0';

export type Outcome = 'PASS' | 'FAIL' | 'INCONCLUSIVE';
export interface CheckResult {
  key: string;
  outcome: Outcome;
  /** A terminal failure cannot be overridden by a reviewer. */
  terminal: boolean;
  overridable: boolean;
  reason: string | null;
  detail: Record<string, unknown>;
}

export interface PolicyContext {
  phoneVerified: boolean;
  /** staff_assisted: no personal device; a named staff member helped at a branch and stands in for device binding. */
  deviceBindingStrength: 'device_bound' | 'synced_passkey' | 'staff_assisted' | null;
  requireSingleDeviceBinding: boolean;
  allowedCountries: string[];
  supportedDocTypes: string[];
  faceMatchThreshold: number;
  faceRejectBelow: number;
  now: Date;
  /** True when another active verified user already holds this document fingerprint. */
  duplicateDocument: boolean;
  /** Document type the citizen declared. A mismatch with the detected type is a review item. */
  declaredDocType: string;
  /** True when this exact document was declined for this person before. */
  blockedDocument?: boolean;
}

export type AssuranceLevel = 'standard' | 'enhanced' | 'assisted';
export interface Decision {
  status: 'VERIFIED' | 'UNDER_REVIEW' | 'FAILED';
  assuranceLevel: AssuranceLevel | null;
  reasonCodes: string[];
  /** For UNDER_REVIEW: true only if a reviewer is allowed to approve it. */
  overridable: boolean;
  checks: CheckResult[];
  policyVersion: string;
}

const pass = (key: string, detail: Record<string, unknown> = {}): CheckResult => ({ key, outcome: 'PASS', terminal: false, overridable: false, reason: null, detail });
const fail = (key: string, reason: string, terminal: boolean, detail: Record<string, unknown> = {}): CheckResult => ({
  key,
  outcome: 'FAIL',
  terminal,
  overridable: !terminal,
  reason,
  detail,
});
const unsure = (key: string, reason: string, detail: Record<string, unknown> = {}): CheckResult => ({ key, outcome: 'INCONCLUSIVE', terminal: false, overridable: true, reason, detail });

export function runChecks(r: NormalizedIdvResult, c: PolicyContext): CheckResult[] {
  const out: CheckResult[] = [];
  const d = r.document;

  out.push(c.phoneVerified ? pass('phone_verified') : fail('phone_verified', 'PHONE_NOT_VERIFIED', true));

  if (!c.deviceBindingStrength) out.push(fail('device_bound', 'DEVICE_NOT_BOUND', true));
  else if (c.deviceBindingStrength === 'staff_assisted') out.push(pass('device_bound', { strength: 'staff_assisted' }));
  else if (c.requireSingleDeviceBinding && c.deviceBindingStrength !== 'device_bound')
    out.push(fail('device_bound', 'DEVICE_BINDING_TOO_WEAK', true, { strength: c.deviceBindingStrength }));
  else out.push(pass('device_bound', { strength: c.deviceBindingStrength }));

  if (!d.detectedType || !c.supportedDocTypes.includes(d.detectedType)) out.push(fail('document_supported', 'DOCUMENT_UNSUPPORTED', true, { detected: d.detectedType }));
  else if (!d.country) out.push(unsure('document_supported', 'COUNTRY_UNREADABLE'));
  else if (!c.allowedCountries.includes(d.country.toUpperCase())) out.push(fail('document_supported', 'COUNTRY_NOT_ALLOWED', true, { country: d.country }));
  else if (d.detectedType !== c.declaredDocType) out.push(unsure('document_supported', 'DOCUMENT_TYPE_MISMATCH', { declared: c.declaredDocType, detected: d.detectedType }));
  else out.push(pass('document_supported', { type: d.detectedType, country: d.country }));

  if (!d.expiryDate) out.push(unsure('document_not_expired', 'EXPIRY_UNREADABLE'));
  else if (new Date(`${d.expiryDate}T23:59:59Z`) < c.now) out.push(fail('document_not_expired', 'DOCUMENT_EXPIRED', true, { expiry: d.expiryDate }));
  else out.push(pass('document_not_expired', { expiry: d.expiryDate }));

  const missing = (['firstName', 'lastName', 'dateOfBirth', 'documentNumber'] as const).filter((k) => !d[k]);
  out.push(missing.length ? unsure('required_fields', 'FIELDS_UNREADABLE', { missing }) : pass('required_fields'));

  const v = d.crossValidation.verdict;
  if (v === 'PASS') out.push(pass('document_consistency', { score: d.crossValidation.score }));
  else if (v === 'FAIL') out.push(fail('document_consistency', 'DOCUMENT_INCONSISTENT', false, { failures: d.crossValidation.failures }));
  else out.push(unsure('document_consistency', v === 'REVIEW' ? 'DOCUMENT_NEEDS_REVIEW' : 'DOCUMENT_CHECK_MISSING', { failures: d.crossValidation.failures }));

  if (r.liveness.passed === true) out.push(pass('liveness', { score: r.liveness.score }));
  else if (r.liveness.passed === false) out.push(fail('liveness', 'LIVENESS_FAILED', true, { score: r.liveness.score }));
  else out.push(unsure('liveness', 'LIVENESS_MISSING'));

  const s = r.face.score;
  if (s === null) out.push(unsure('face_match', 'FACE_MATCH_MISSING'));
  else if (s >= c.faceMatchThreshold) out.push(pass('face_match', { score: s }));
  else if (s < c.faceRejectBelow) out.push(fail('face_match', 'FACE_MISMATCH', true, { score: s }));
  else out.push(unsure('face_match', 'FACE_MATCH_LOW', { score: s, threshold: c.faceMatchThreshold }));

  // Someone else holds this document. That is either a person re-registering or a stolen ID, and the machine cannot tell
  // which. It goes to a person (an administrator): not a failure, so the real owner is not turned away, and not
  // overridable by an ordinary reviewer.
  out.push(c.duplicateDocument ? { key: 'duplicate_document', outcome: 'FAIL', terminal: false, overridable: false, reason: 'DUPLICATE_DOCUMENT', detail: {} } : pass('duplicate_document'));
  if (c.blockedDocument) out.push(fail('document_not_blocked', 'DOCUMENT_BLOCKED', true));
  return out;
}

/**
 * Turns check results into a decision.
 *   any terminal failure          -> FAILED (no reviewer can approve it)
 *   any other non-pass            -> UNDER_REVIEW
 *   everything passes             -> VERIFIED
 * The provider's own verdict is evidence only and is never consulted here.
 */
/** Assisted checks rest on a staff member's presence, not the person's own device, so they get their own level. */
export const assuranceFor = (b: string | null): AssuranceLevel => (b === 'device_bound' ? 'enhanced' : b === 'staff_assisted' ? 'assisted' : 'standard');

export function decide(checks: CheckResult[], c: Pick<PolicyContext, 'deviceBindingStrength'>): Decision {
  const terminal = checks.filter((k) => k.outcome === 'FAIL' && k.terminal);
  const open = checks.filter((k) => k.outcome !== 'PASS' && !k.terminal);
  if (terminal.length)
    return { status: 'FAILED', assuranceLevel: null, reasonCodes: terminal.map((k) => k.reason!), overridable: false, checks, policyVersion: POLICY_VERSION };
  if (open.length)
    return { status: 'UNDER_REVIEW', assuranceLevel: null, reasonCodes: open.map((k) => k.reason!), overridable: open.every((k) => k.overridable), checks, policyVersion: POLICY_VERSION };
  return {
    status: 'VERIFIED',
    assuranceLevel: assuranceFor(c.deviceBindingStrength),
    reasonCodes: [],
    overridable: false,
    checks,
    policyVersion: POLICY_VERSION,
  };
}

/** Customer-safe wording. The citizen never sees which fraud signal fired. */
export const CITIZEN_MESSAGES: Record<string, string> = {
  DOCUMENT_EXPIRED: 'This document has expired. Please use a valid one.',
  DOCUMENT_UNSUPPORTED: 'We cannot accept this type of document. Use a national ID, driver’s permit or passport.',
  COUNTRY_NOT_ALLOWED: 'We cannot accept this type of document. Use a national ID, driver’s permit or passport.',
  LIVENESS_FAILED: 'We could not confirm a live person. Please try again in good light.',
  FACE_MISMATCH: 'We could not match your face to the document photo.',
  DUPLICATE_DOCUMENT: 'We need a person to check this before we can finish. Please visit a branch or contact support, and bring your ID.',
  DEVICE_NOT_BOUND: 'Set up device sign-in first.',
  DEVICE_BINDING_TOO_WEAK: 'Use a passkey stored on this device only.',
  PHONE_NOT_VERIFIED: 'Verify your phone number first.',
  DOCUMENT_BLOCKED: 'This document was declined before and can’t be used again. Use a different one.',
};

/**
 * Failure reasons that are about the document itself. After one of these the person cannot submit the same
 * document type again; a person-side failure (liveness, device, phone) can simply be retried.
 * A reviewer rejection always blocks, because a person judged the document.
 */
export const DOCUMENT_BLOCKING_REASONS = new Set(['DOCUMENT_EXPIRED', 'DOCUMENT_UNSUPPORTED', 'COUNTRY_NOT_ALLOWED', 'FACE_MISMATCH', 'DUPLICATE_DOCUMENT', 'DOCUMENT_BLOCKED', 'DOCUMENT_INCONSISTENT']);

export type Severity = 'critical' | 'high' | 'medium' | 'low';
const SEV: Record<string, Severity> = {
  DUPLICATE_DOCUMENT: 'critical', DOCUMENT_BLOCKED: 'critical', SUSPECTED_FRAUD: 'critical',
  FACE_MISMATCH: 'high', FACE_MISMATCH_CONFIRMED: 'high', LIVENESS_FAILED: 'high', DOCUMENT_INCONSISTENT: 'high',
  DOCUMENT_EXPIRED: 'medium', DOCUMENT_UNSUPPORTED: 'medium', COUNTRY_NOT_ALLOWED: 'medium', DEVICE_BINDING_TOO_WEAK: 'medium',
};
const RANK: Severity[] = ['low', 'medium', 'high', 'critical'];
export const severityFor = (codes: string[]): Severity => codes.reduce<Severity>((m, c) => (RANK.indexOf(SEV[c] ?? 'low') > RANK.indexOf(m) ? SEV[c]! : m), 'low');

/** Explains what each failure means, for staff. Never shown to the citizen. */
export const STAFF_EXPLANATIONS: Record<string, string> = {
  DUPLICATE_DOCUMENT: 'The same document is already attached to another active PRUUF user. Possible shared or stolen ID.',
  DOCUMENT_BLOCKED: 'This person tried a document that was already declined for them.',
  FACE_MISMATCH: 'The selfie scored below the hard reject line against the document photo.',
  LIVENESS_FAILED: 'The liveness check did not see a live person (photo of a photo, screen or mask).',
  DOCUMENT_EXPIRED: 'The document expiry date is in the past.',
  DOCUMENT_UNSUPPORTED: 'The document type could not be identified or is not accepted.',
  COUNTRY_NOT_ALLOWED: 'The document was issued by a country outside the allowed list.',
  DOCUMENT_INCONSISTENT: 'Fields on the document did not agree with each other (MRZ, barcode, printed text).',
  DEVICE_NOT_BOUND: 'No passkey was bound to the session.',
  DEVICE_BINDING_TOO_WEAK: 'The passkey is synced across devices, but policy requires one bound to this device.',
  PHONE_NOT_VERIFIED: 'The phone step was not completed.',
  FACE_MISMATCH_CONFIRMED: 'A reviewer confirmed the face does not match the document.',
  DOCUMENT_UNREADABLE: 'A reviewer could not read the document.',
  SUSPECTED_FRAUD: 'A reviewer marked the attempt as suspected fraud.',
  OTHER: 'Rejected by a reviewer; see the note.',
};

/**
 * 0 to 100, higher is riskier. A simple, explainable heuristic over the check results, so staff can sort and
 * triage. It never changes the decision; the policy above decides.
 */
export function riskScore(checks: { outcome: string; terminal: boolean; reason: string | null; detail: any }[]): number {
  let r = 0;
  for (const c of checks) {
    if (c.outcome === 'FAIL') r += c.terminal ? (SEV[c.reason ?? ''] === 'critical' ? 55 : 35) : 20;
    else if (c.outcome === 'INCONCLUSIVE') r += 12;
    const s = typeof c.detail?.score === 'number' ? c.detail.score : null;
    if (s !== null && s < 0.9) r += Math.round((0.9 - s) * 40);
  }
  return Math.min(100, r);
}
export const citizenMessage = (codes: string[]) => CITIZEN_MESSAGES[codes[0] ?? ''] ?? 'We could not complete your verification.';
