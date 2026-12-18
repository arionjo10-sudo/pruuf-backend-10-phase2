// Shared browser-only data for the GitHub Pages demo (npm run build:pages).
// The citizen app (api-demo.js) and the staff console (admin-demo.js) both read and write this one store in
// localStorage, so an attempt made in the citizen app shows up in the staff console on the same browser.
// Nothing here leaves the browser.

export class ApiError extends Error {
  constructor(status, body) {
    const e = body?.error ?? {};
    super(e.message || 'Something went wrong. Please try again.');
    this.status = status;
    this.code = e.code || 'UNKNOWN';
    this.extra = e;
    this.retryAfter = e.retryAfter;
  }
}
export const fail = (status, code, message, extra = {}) => { throw new ApiError(status, { error: { code, message, ...extra } }); };

const KEY = 'pruuf.demo.v1';
const EVKEY = 'pruuf.demo.ev.v1';
const DEFAULTS = () => ({ users: {}, sessions: {}, challenges: {}, idv: {}, sms: {}, verifs: [], reviews: [], blocks: [], appeals: [], assistCodes: [], audit: [], staff: {}, seeded: false });
const read = (k) => { try { return JSON.parse(localStorage.getItem(k)) || null; } catch { return null; } };

export const db = Object.assign(DEFAULTS(), read(KEY) || {});
/** Re-read the store before every call, because the citizen app and the console may be open in two tabs. */
export function sync() {
  const fresh = Object.assign(DEFAULTS(), read(KEY) || {});
  for (const k of Object.keys(db)) delete db[k];
  Object.assign(db, fresh);
}
export const save = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* storage full or blocked: the demo keeps working for this page view */ } };

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const id = (n = 16) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');
export const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : `${id(4)}-${id(2)}-${id(2)}-${id(2)}-${id(6)}`);
export const now = () => new Date().toISOString();
export const ago = (ms) => new Date(Date.now() - ms).toISOString();
export const addDays = (d) => new Date(Date.now() + d * 86400000).toISOString();
const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const pruufId = () => 'PRF-' + Array.from({ length: 3 }, () => Array.from({ length: 4 }, () => ALPH[(Math.random() * ALPH.length) | 0]).join('')).join('-');

// ---- evidence pictures: small JPEG thumbnails, newest 24 kept, so localStorage never fills up
export function evPut(evId, dataUrl) {
  if (!dataUrl) return;
  const all = read(EVKEY) || [];
  all.push([evId, dataUrl]);
  while (all.length > 24) all.shift();
  try { localStorage.setItem(EVKEY, JSON.stringify(all)); } catch { /* skip the picture, keep the record */ }
}
export const evGet = (evId) => (read(EVKEY) || []).find((x) => x[0] === evId)?.[1] ?? null;
export async function thumb(blob, max = 560) {
  try {
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.62);
  } catch { return null; }
}

// ---- tamper-evident event log: each entry's hash covers the one before it
async function sha(text) {
  if (crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  let h1 = 0x811c9dc5, h2 = 0x1b873593; // fallback for non-secure contexts (a file opened from disk)
  for (let i = 0; i < text.length; i++) { h1 = Math.imul(h1 ^ text.charCodeAt(i), 16777619); h2 = Math.imul(h2 ^ text.charCodeAt(i), 2246822519); }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}
const bodyOf = (e) => JSON.stringify([e.seq, e.ts, e.actor_type, e.actor_id, e.action, e.subject_type, e.subject_id, e.detail]);
export async function audit(actorType, actorId, action, subjectType = null, subjectId = null, detail = {}, ts = now()) {
  const prev = db.audit[db.audit.length - 1];
  const e = { seq: prev ? prev.seq + 1 : 1, ts, actor_type: actorType, actor_id: actorId, action, subject_type: subjectType, subject_id: subjectId, detail, prev: prev?.hash ?? 'genesis' };
  e.hash = await sha(`${e.prev}|${bodyOf(e)}`);
  db.audit.push(e);
  if (db.audit.length > 600) db.audit.splice(0, db.audit.length - 500);
}
export async function verifyChain() {
  let prev = null;
  for (const e of db.audit) {
    if (prev && e.prev !== prev.hash) return { ok: false, checked: db.audit.indexOf(e), brokenAtSeq: e.seq };
    if (e.hash !== (await sha(`${e.prev}|${bodyOf(e)}`))) return { ok: false, checked: db.audit.indexOf(e), brokenAtSeq: e.seq };
    prev = e;
  }
  return { ok: true, checked: db.audit.length };
}

// ---- the engine's decision, shared by both sides. Mirrors the policy in src/domain/policy.ts.
export const THRESHOLDS = { faceMatch: 0.8, faceRejectBelow: 0.4 };
export const POLICY = 'pruuf-policy-1.0';
export const BLOCKING = new Set(['DOCUMENT_EXPIRED', 'DOCUMENT_UNSUPPORTED', 'COUNTRY_NOT_ALLOWED', 'FACE_MISMATCH', 'DUPLICATE_DOCUMENT', 'DOCUMENT_BLOCKED', 'DOCUMENT_INCONSISTENT']);
const SEV = {
  DUPLICATE_DOCUMENT: 'critical', DOCUMENT_BLOCKED: 'critical', SUSPECTED_FRAUD: 'critical',
  FACE_MISMATCH: 'high', FACE_MISMATCH_CONFIRMED: 'high', LIVENESS_FAILED: 'high', DOCUMENT_INCONSISTENT: 'high',
  DOCUMENT_EXPIRED: 'medium', DOCUMENT_UNSUPPORTED: 'medium', COUNTRY_NOT_ALLOWED: 'medium', DEVICE_BINDING_TOO_WEAK: 'medium',
};
const RANK = ['low', 'medium', 'high', 'critical'];
export const severityFor = (codes) => codes.reduce((m, c) => (RANK.indexOf(SEV[c] ?? 'low') > RANK.indexOf(m) ? SEV[c] : m), 'low');
export const EXPLAIN = {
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
export function riskScore(checks) {
  let r = 0;
  for (const c of checks) {
    if (c.outcome === 'FAIL') r += c.terminal ? (SEV[c.reason ?? ''] === 'critical' ? 55 : 35) : 20;
    else if (c.outcome === 'INCONCLUSIVE') r += 12;
    const s = typeof c.detail?.score === 'number' ? c.detail.score : null;
    if (s !== null && s < 0.9) r += Math.round((0.9 - s) * 40);
  }
  return Math.min(100, r);
}

/** What each mock-engine scenario decides, and the check results behind it. */
export const OUTCOME = {
  pass: { state: 'VERIFIED' },
  face_mismatch: { state: 'UNDER_REVIEW', code: 'FACE_MATCH_LOW', overridable: true },
  unreadable: { state: 'UNDER_REVIEW', code: 'FIELDS_UNREADABLE', overridable: true },
  face_reject: { state: 'FAILED', code: 'FACE_MISMATCH' },
  liveness_fail: { state: 'FAILED', code: 'LIVENESS_FAILED' },
  expired: { state: 'FAILED', code: 'DOCUMENT_EXPIRED' },
  unsupported: { state: 'FAILED', code: 'DOCUMENT_UNSUPPORTED' },
  duplicate: { state: 'UNDER_REVIEW', code: 'DUPLICATE_DOCUMENT', overridable: false },
};
const mk = (key, outcome, extra = {}) => ({ check_key: key, outcome, terminal: false, overridable: false, reason: null, detail: {}, provider: 'mock', provider_version: '1.0', model_versions: { face: 'mock-face-1', liveness: 'mock-live-1' }, policy_version: POLICY, ...extra });
export function buildChecks(scenario, { binding = 'device_bound', docType, expiry } = {}) {
  const o = OUTCOME[scenario] ?? OUTCOME.pass;
  const face = { pass: 0.94, face_mismatch: 0.66, unreadable: 0.9, face_reject: 0.31, liveness_fail: 0.9, expired: 0.92, unsupported: 0.9, duplicate: 0.93 }[scenario] ?? 0.94;
  const live = scenario === 'liveness_fail' ? 0.22 : 0.97;
  const c = [mk('phone_verified', 'PASS'), mk('device_bound', 'PASS', { detail: { strength: binding } })];
  const code = o.code;
  if (scenario === 'unsupported') c.push(mk('document_supported', 'FAIL', { terminal: true, reason: code, detail: { detected: 'unknown', declared: docType } }));
  else c.push(mk('document_supported', 'PASS', { detail: { detected: docType, country: 'TT' } }));
  if (scenario === 'unsupported') return c;
  if (scenario === 'expired') c.push(mk('document_not_expired', 'FAIL', { terminal: true, reason: code, detail: { expiry: expiry || '2023-03-03' } }));
  else c.push(mk('document_not_expired', 'PASS', { detail: { expiry } }));
  if (scenario === 'unreadable') c.push(mk('required_fields', 'INCONCLUSIVE', { overridable: true, reason: code, detail: { missing: ['date_of_birth'] } }));
  else c.push(mk('required_fields', 'PASS'));
  c.push(mk('document_consistency', 'PASS', { detail: { score: 0.98 } }));
  c.push(mk('liveness', scenario === 'liveness_fail' ? 'FAIL' : 'PASS', scenario === 'liveness_fail' ? { terminal: true, reason: code, detail: { score: live } } : { detail: { score: live } }));
  if (scenario === 'face_reject') c.push(mk('face_match', 'FAIL', { terminal: true, reason: code, detail: { score: face } }));
  else if (scenario === 'face_mismatch') c.push(mk('face_match', 'INCONCLUSIVE', { overridable: true, reason: code, detail: { score: face, threshold: THRESHOLDS.faceMatch } }));
  else c.push(mk('face_match', 'PASS', { detail: { score: face } }));
  if (scenario === 'duplicate') c.push(mk('duplicate_document', 'FAIL', { reason: code }));
  else c.push(mk('duplicate_document', 'PASS'));
  c.push(mk('document_not_blocked', 'PASS'));
  return c;
}
export const lastFour = (u) => String(u.phone || '').slice(-4);
export const activeBlocks = (userId) => db.blocks.filter((b) => b.userId === userId && !b.liftedAt);
export const blockedTypes = (userId) => activeBlocks(userId).map((b) => b.documentType);

// ---------------------------------------------------------------- appeals (same rules as the server)
export const APPEAL_HOURS = 48;
/** A control a reviewer may not overturn alone: duplicate or blocked document, suspected fraud, failed liveness. */
export const isHardFailure = (codes) => severityFor(codes) === 'critical' || codes.includes('LIVENESS_FAILED');
export const appealState = (a) => a.resolution ?? 'open';
export const appealOverdue = (a) => !a.resolvedAt && new Date(a.dueAt).getTime() < Date.now();
/** What the person may see. Reviewer notes and reason codes stay on the staff side. */
export function citizenAppeal(a) {
  if (!a) return null;
  const state = appealState(a);
  return {
    state, openedAt: a.openedAt, dueAt: a.dueAt, overdue: appealOverdue(a), retryAvailable: state === 'overturned' && !a.retryUsedAt,
    message: state === 'open' ? 'A person on our team is looking at your attempt again. We will tell you the result here.'
      : state === 'overturned' ? 'A person checked and agreed the first result should not stand. You can try again now.'
      : 'A person checked and the result stands. You can still try again with a different document.',
  };
}
export const appealStats = () => {
  const o = db.appeals.filter((a) => a.resolution === 'overturned').length, u = db.appeals.filter((a) => a.resolution === 'upheld').length;
  return { open: db.appeals.filter((a) => !a.resolvedAt).length, overdue: db.appeals.filter(appealOverdue).length, overturned: o, upheld: u, overturnRate: o + u ? o / (o + u) : null };
};

// ---------------------------------------------------------------- assisted checks
export const normAssist = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export function liveAssist(code) {
  const c = db.assistCodes.find((x) => x.code === normAssist(code));
  if (!c || c.usedAt || new Date(c.expiresAt) <= new Date()) fail(400, 'ASSIST_CODE_INVALID', 'This staff code is not valid. Ask the staff member for a new one.');
  return c;
}
