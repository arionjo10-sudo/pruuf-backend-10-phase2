import { describe, expect, it } from 'vitest';
import { decide, runChecks, type PolicyContext } from '../src/domain/policy.js';
import { canTransition, assertTransition, IllegalTransition, type Status } from '../src/domain/lifecycle.js';
import type { NormalizedIdvResult } from '../src/providers/idv/types.js';

const good = (): NormalizedIdvResult => ({
  providerRef: 'r', providerVersion: 'v', models: {}, providerFinal: 'verified',
  document: { detectedType: 'national_id', country: 'TT', firstName: 'A', lastName: 'B', dateOfBirth: '1990-01-01', documentNumber: 'X1', expiryDate: '2030-01-01', crossValidation: { verdict: 'PASS', score: 0.9, failures: [] } },
  liveness: { passed: true, score: 0.9, mode: 'active' },
  face: { passed: true, score: 0.95, thresholdUsed: 0.8 },
});
const ctx = (o: Partial<PolicyContext> = {}): PolicyContext => ({
  phoneVerified: true, deviceBindingStrength: 'device_bound', requireSingleDeviceBinding: false, allowedCountries: ['TT'],
  supportedDocTypes: ['national_id', 'permit', 'passport'], faceMatchThreshold: 0.8, faceRejectBelow: 0.4,
  now: new Date('2026-12-09T00:00:00Z'), duplicateDocument: false, declaredDocType: 'national_id', ...o,
});
const run = (r: NormalizedIdvResult, c = ctx()) => decide(runChecks(r, c), c);

describe('policy engine', () => {
  it('verifies when every check passes, enhanced for a device-bound passkey', () => {
    const d = run(good());
    expect(d.status).toBe('VERIFIED');
    expect(d.assuranceLevel).toBe('enhanced');
    expect(d.checks.every((c) => c.outcome === 'PASS')).toBe(true);
  });

  it('gives standard assurance for a synced passkey', () => {
    expect(run(good(), ctx({ deviceBindingStrength: 'synced_passkey' })).assuranceLevel).toBe('standard');
  });

  it('fails a synced passkey when single-device binding is required', () => {
    const d = run(good(), ctx({ deviceBindingStrength: 'synced_passkey', requireSingleDeviceBinding: true }));
    expect(d.status).toBe('FAILED');
    expect(d.reasonCodes).toContain('DEVICE_BINDING_TOO_WEAK');
  });

  it('ignores the provider verdict: provider says verified but the document is expired', () => {
    const r = good();
    r.document.expiryDate = '2026-01-01';
    expect(r.providerFinal).toBe('verified');
    const d = run(r);
    expect(d.status).toBe('FAILED');
    expect(d.reasonCodes).toEqual(['DOCUMENT_EXPIRED']);
  });

  it('is not fooled by a provider that says failed when our checks pass', () => {
    const r = good();
    r.providerFinal = 'failed';
    expect(run(r).status).toBe('VERIFIED');
  });

  it('treats a document that expires today as still valid', () => {
    const r = good();
    r.document.expiryDate = '2026-12-09';
    expect(run(r, ctx({ now: new Date('2026-12-09T08:00:00Z') })).status).toBe('VERIFIED');
  });

  it.each([
    ['liveness failed', (r: NormalizedIdvResult) => { r.liveness.passed = false; }, 'LIVENESS_FAILED'],
    ['face far below threshold', (r: NormalizedIdvResult) => { r.face.score = 0.2; }, 'FACE_MISMATCH'],
    ['unsupported document', (r: NormalizedIdvResult) => { r.document.detectedType = null; }, 'DOCUMENT_UNSUPPORTED'],
    ['country not allowed', (r: NormalizedIdvResult) => { r.document.country = 'US'; }, 'COUNTRY_NOT_ALLOWED'],
  ])('hard-fails (no reviewer override): %s', (_n, mutate, code) => {
    const r = good();
    mutate(r);
    const d = run(r);
    expect(d.status).toBe('FAILED');
    expect(d.reasonCodes).toContain(code);
    expect(d.overridable).toBe(false);
  });

  it('hard-fails a duplicate document and a missing phone or device', () => {
    expect(run(good(), ctx({ duplicateDocument: true })).reasonCodes).toContain('DUPLICATE_DOCUMENT');
    expect(run(good(), ctx({ phoneVerified: false })).status).toBe('FAILED');
    expect(run(good(), ctx({ deviceBindingStrength: null })).reasonCodes).toContain('DEVICE_NOT_BOUND');
  });

  it('sends a borderline face match to review, and a reviewer may override it', () => {
    const r = good();
    r.face.score = 0.61;
    const d = run(r);
    expect(d.status).toBe('UNDER_REVIEW');
    expect(d.reasonCodes).toEqual(['FACE_MATCH_LOW']);
    expect(d.overridable).toBe(true);
  });

  it.each([
    ['null face score', (r: NormalizedIdvResult) => { r.face.score = null; r.face.passed = null; }, 'FACE_MATCH_MISSING'],
    ['null liveness', (r: NormalizedIdvResult) => { r.liveness.passed = null; }, 'LIVENESS_MISSING'],
    ['no document number', (r: NormalizedIdvResult) => { r.document.documentNumber = null; }, 'FIELDS_UNREADABLE'],
    ['no expiry', (r: NormalizedIdvResult) => { r.document.expiryDate = null; }, 'EXPIRY_UNREADABLE'],
    ['cross validation missing', (r: NormalizedIdvResult) => { r.document.crossValidation.verdict = null; }, 'DOCUMENT_CHECK_MISSING'],
  ])('fails closed: %s is inconclusive, never a silent pass', (_n, mutate, code) => {
    const r = good();
    mutate(r);
    const d = run(r);
    expect(d.status).toBe('UNDER_REVIEW');
    expect(d.reasonCodes).toContain(code);
  });

  it('routes a declared-versus-detected document mismatch to review', () => {
    expect(run(good(), ctx({ declaredDocType: 'passport' })).reasonCodes).toContain('DOCUMENT_TYPE_MISMATCH');
  });

  it('puts a failed consistency check in review, but a terminal failure wins over it', () => {
    const r = good();
    r.document.crossValidation.verdict = 'FAIL';
    expect(run(r).status).toBe('UNDER_REVIEW');
    r.liveness.passed = false;
    expect(run(r).status).toBe('FAILED');
  });

  it('records the policy version on every decision', () => {
    expect(run(good()).policyVersion).toBe('pruuf-policy-1.0');
  });
});

describe('lifecycle state machine', () => {
  const all: Status[] = ['PENDING', 'IN_PROGRESS', 'VERIFIED', 'UNDER_REVIEW', 'FAILED', 'EXPIRED', 'SUSPENDED'];
  const allowed = new Set(['PENDING>IN_PROGRESS', 'IN_PROGRESS>VERIFIED', 'IN_PROGRESS>UNDER_REVIEW', 'IN_PROGRESS>FAILED', 'UNDER_REVIEW>VERIFIED', 'UNDER_REVIEW>FAILED', 'VERIFIED>EXPIRED', 'VERIFIED>SUSPENDED', 'SUSPENDED>VERIFIED', 'SUSPENDED>EXPIRED']);

  it('allows exactly the documented moves and nothing else', () => {
    for (const a of all) for (const b of all) expect(canTransition(a, b), `${a}>${b}`).toBe(allowed.has(`${a}>${b}`));
  });

  it('cannot reach VERIFIED from PENDING, FAILED or EXPIRED', () => {
    for (const from of ['PENDING', 'FAILED', 'EXPIRED'] as Status[]) expect(() => assertTransition(from, 'VERIFIED')).toThrow(IllegalTransition);
  });
});
