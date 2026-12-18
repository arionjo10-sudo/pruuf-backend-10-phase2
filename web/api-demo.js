// Browser-only stand-in for the PRUUF API, used by the GitHub Pages build (npm run build:pages).
// It has the same exports as api.js and answers the same calls the citizen app makes, so the real app code runs
// unchanged. Nothing leaves the browser: no SMS is sent, photos are not uploaded, passkeys are simulated, and
// the outcome comes from the scenario picked in the DEV panel, the same scenarios the real mock engine uses.
// State lives in localStorage (see demo-store.js), shared with the staff console, so a reload keeps your place
// and a failed attempt shows up in the console.

import { NOTICE_VERSION } from './notice.js';
import { ApiError, db, save, sync, sleep, id, uuid, fail, now, addDays, pruufId, evPut, thumb, audit, OUTCOME, BLOCKING, POLICY, buildChecks, blockedTypes, liveAssist, APPEAL_HOURS, isHardFailure, citizenAppeal } from './demo-store.js';

export { ApiError };

const MESSAGES = {
  DOCUMENT_EXPIRED: 'This document has expired. Please use a valid one.',
  DOCUMENT_UNSUPPORTED: 'We cannot accept this type of document. Use a national ID, driver’s permit or passport.',
  LIVENESS_FAILED: 'We could not confirm a live person. Please try again in good light.',
  FACE_MISMATCH: 'We could not match your face to the document photo.',
  DUPLICATE_DOCUMENT: 'We need a person to check this before we can finish. Please visit a branch or contact support, and bring your ID.',
};

function status(u) {
  const v = u.verification;
  const base = { state: v.state, assuranceLevel: v.assuranceLevel ?? null, expiresAt: v.expiresAt ?? null, verifiedAt: v.verifiedAt ?? null };
  if (v.state === 'FAILED') {
    const cur = db.verifs.find((x) => x.userId === u.id && !x.supersededAt);
    const a = cur ? db.appeals.find((x) => x.verificationId === cur.id) : null;
    const appeal = citizenAppeal(a);
    const free = db.appeals.some((x) => x.userId === u.id && x.resolution === 'overturned' && !x.retryUsedAt);
    return { ...base, message: MESSAGES[v.code] ?? 'We could not complete your verification.', canRetry: appeal?.state !== 'open', canAppeal: !appeal, appeal, freeRetry: free };
  }
  if (v.state === 'UNDER_REVIEW') return { ...base, message: 'A person on our team is checking your details. This usually takes one working day.', canRetry: false };
  if (v.state === 'SUSPENDED') return { ...base, message: null, canRetry: false };
  return { ...base, message: null, canRetry: false };
}
function session(token) {
  const s = token && db.sessions[token];
  if (!s) fail(401, 'UNAUTHENTICATED', 'Please sign in again.');
  return { s, u: db.users[s.userId] };
}
const me = (s, u) => ({ userId: u.id, assisted: s.assistedBy ? { staffName: s.assistedName } : null, status: status(u), devices: u.devices, deviceSignedIn: !!s.deviceAt, blockedDocuments: blockedTypes(u.id) });
const transition = (v, from, to, actor, actorId, codes = [], note = null) => v.transitions.push({ from_status: from, to_status: to, actor_type: actor, actor_id: actorId, reason_codes: codes, note, created_at: now() });

async function handle(method, path, token, json, form) {
  sync();
  const p = path.split('?')[0];
  const q = new URLSearchParams(path.split('?')[1] || '');
  const route = `${method} ${p}`;

  if (route === 'GET /health') return { status: 'ok', mode: 'sandbox', policy: POLICY.replace('pruuf-policy-', ''), provider: 'mock', phone: 'simulated' };
  if (route === 'GET /dev/info') return { dev: true, demo: true, mockIdv: true, scenarios: Object.keys(OUTCOME), demoStaff: [] };

  const am = route.match(/^GET \/v1\/assist\/([^/]+)$/);
  if (am) { const c = liveAssist(decodeURIComponent(am[1])); return { staffName: c.staffName, expiresAt: c.expiresAt }; }
  if (route === 'GET /v1/notice') return { version: NOTICE_VERSION, evidenceRetentionDays: 30 };

  if (route === 'POST /v1/auth/otp/request') {
    const digits = String(json?.phone ?? '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
    if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(digits)) fail(400, 'INVALID_PHONE', 'Enter a valid mobile number.');
    if (!json?.consent) fail(400, 'CONSENT_REQUIRED', 'You must accept the privacy notice to continue.');
    if (json.noticeVersion !== undefined && json.noticeVersion !== NOTICE_VERSION) fail(409, 'NOTICE_VERSION_MISMATCH', 'The privacy notice was updated. Please reload the page and read it again.');
    const phone = '+1' + digits;
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const challengeId = id();
    db.challenges[challengeId] = { phone, code, at: Date.now() };
    db.sms[phone] = { code, body: `Your PRUUF Verify code is ${code}. It expires in 5 minutes. Never share it.\n@pruuf #${code}`, at: Date.now() };
    save();
    return { challengeId, maskedPhone: `+1${digits.slice(0, 3)}***${digits.slice(6)}`, expiresInSec: 300, resendAfterSec: 30, codeLength: 6 };
  }
  if (route === 'GET /dev/sms') {
    const d = String(q.get('phone') ?? '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
    return db.sms['+1' + d] ?? {};
  }
  if (route === 'POST /v1/auth/otp/verify') {
    const helper = json?.assistCode ? liveAssist(json.assistCode) : null;
    const c = db.challenges[json?.challengeId];
    if (!c || Date.now() - c.at > 300000) fail(400, 'OTP_EXPIRED', 'That code has expired. Request a new one.');
    if (c.code !== json?.code) fail(400, 'OTP_INVALID', 'That code isn’t right. Check the message and try again.');
    delete db.challenges[json.challengeId];
    let u = Object.values(db.users).find((x) => x.phone === c.phone);
    const created = !u;
    if (!u) {
      u = { id: pruufId(), phone: c.phone, devices: [], blocked: [], verification: { state: 'PENDING' }, attempts: 0, createdAt: now() };
      db.users[u.id] = u;
    }
    const sessionToken = id(24);
    db.sessions[sessionToken] = { userId: u.id, deviceAt: null, phoneAt: now(), assistedBy: helper?.adminId ?? null, assistedName: helper?.staffName ?? null };
    if (helper) { helper.usedAt = now(); helper.userId = u.id; await audit('admin', helper.adminId, 'assist.started', 'user', u.id); }
    await audit('user', u.id, created ? 'user.created' : 'user.signed_in', 'user', u.id, { method: 'sms_otp' });
    save();
    return { userId: u.id, created, assisted: !!helper, sessionToken };
  }
  if (route === 'POST /v1/auth/logout') { delete db.sessions[token]; save(); return { ok: true }; }

  const { s, u } = session(token);
  if (route === 'GET /v1/me') return me(s, u);
  if (route === 'GET /v1/verification/status') return status(u);
  if (route === 'POST /dev/restart') {
    for (const v of db.verifs) if (v.userId === u.id && !v.supersededAt && v.status === 'IN_PROGRESS') { v.supersededAt = now(); }
    u.verification = { state: 'PENDING' }; save(); return { ok: true };
  }
  if (route === 'POST /v1/devices/register/options' || route === 'POST /v1/devices/auth/options') return { challenge: id() };
  if (route === 'POST /v1/devices/register/verify') {
    u.devices.push({ id: id(8), label: 'This browser', bindingStrength: 'device_bound', createdAt: now() });
    s.deviceAt = now();
    await audit('user', u.id, 'device.registered', 'user', u.id, { strength: 'device_bound' });
    save();
    return { bindingStrength: 'device_bound' };
  }
  if (route === 'POST /v1/devices/auth/verify') { s.deviceAt = now(); save(); return { ok: true }; }
  if (route === 'POST /v1/verification/appeal') {
    const cur = db.verifs.find((x) => x.userId === u.id && !x.supersededAt);
    if (!cur || u.verification.state !== 'FAILED') fail(409, 'NOTHING_TO_APPEAL', 'There is no failed attempt to appeal.');
    if (db.appeals.some((x) => x.verificationId === cur.id)) fail(409, 'APPEAL_EXISTS', 'You already asked for this attempt to be checked.');
    const note = String(json?.note ?? '').trim().slice(0, 500) || null;
    const a = { id: uuid(), verificationId: cur.id, userId: u.id, note, reasonCodes: cur.reasonCodes, hard: isHardFailure(cur.reasonCodes), openedAt: now(), dueAt: new Date(Date.now() + APPEAL_HOURS * 3600000).toISOString(), resolvedAt: null, resolution: null, reviewerId: null, reviewerReason: null, reviewerNote: null, retryUsedAt: null };
    db.appeals.push(a);
    await audit('user', u.id, 'appeal.opened', 'verification', cur.id, { appealId: a.id, hasNote: !!note });
    save();
    return citizenAppeal(a);
  }
  if (route === 'POST /v1/me/evidence/delete') return { deleted: 3 };

  const openCheck = () => {
    const v = u.verification.state === 'IN_PROGRESS' ? db.verifs.find((x) => x.userId === u.id && !x.supersededAt && x.status === 'IN_PROGRESS') : null;
    if (!v) return null;
    const ss = v.session, needsBack = v.docType !== 'passport';
    const nextStep = ss.liveness_at ? 'processing' : !ss.front_at ? 'front' : needsBack && !ss.back_at ? 'back' : 'liveness';
    return { idvSessionId: ss.id, documentType: v.docType, needsBack, nextStep };
  };
  if (route === 'GET /v1/verification/current') return { current: openCheck() };

  if (route === 'POST /v1/verification/start') {
    const open = openCheck();
    if (open) {
      if (open.documentType === json.documentType && open.nextStep !== 'processing') return { ...open, resumed: true };
      fail(409, 'VERIFICATION_ACTIVE', 'You have a check in progress. Continue it where you left off.');
    }
    if (!s.deviceAt && !s.assistedBy) fail(403, 'DEVICE_REQUIRED', 'Set up device sign-in first.');
    if (blockedTypes(u.id).includes(json.documentType)) fail(403, 'DOCUMENT_BLOCKED', 'This document was declined before and can’t be used again. Choose a different one.');
    if (['VERIFIED', 'UNDER_REVIEW'].includes(u.verification.state)) fail(409, 'VERIFICATION_ACTIVE', 'You already have a verification on file.');
    const freeA = db.appeals.find((x) => x.userId === u.id && x.resolution === 'overturned' && !x.retryUsedAt);
    if (freeA) freeA.retryUsedAt = now();
    const idvSessionId = id(8);
    const profile = json.test?.profile ?? {};
    for (const o of db.verifs) if (o.userId === u.id && !o.supersededAt) o.supersededAt = now();
    const verifId = uuid();
    db.verifs.push({
      id: verifId, userId: u.id, status: 'IN_PROGRESS', reasonCodes: [], decisionBasis: null, decidedAt: null, createdAt: now(), supersededAt: null, docType: json.documentType,
      identity: { first_name: profile.firstName ?? null, last_name: profile.lastName ?? null, date_of_birth: profile.dateOfBirth ?? null, document_number: profile.documentNumber ?? null, document_expiry: profile.expiryDate ?? null, document_type: json.documentType, issuing_country: 'TT' },
      session: { id: idvSessionId, provider: 'mock', document_type: json.documentType, country_code: 'TT', device_binding_strength: s.assistedBy ? 'staff_assisted' : 'device_bound', assisted_by: s.assistedBy ?? null, assisted_by_name: s.assistedName ?? null, phone_verified_at: s.phoneAt ?? now(), device_authenticated_at: s.deviceAt, created_at: now(), front_at: null, back_at: null, liveness_at: null, finalized_at: null },
      checks: [], transitions: [], evidence: [],
    });
    transition(db.verifs[db.verifs.length - 1], 'PENDING', 'IN_PROGRESS', 'user', u.id);
    db.idv[idvSessionId] = { userId: u.id, documentType: json.documentType, scenario: json.test?.scenario || 'pass', profile, verifId, done: false };
    u.verification = { state: 'IN_PROGRESS' };
    await audit('user', u.id, 'verification.started', 'verification', verifId, { documentType: json.documentType });
    save();
    return { idvSessionId, needsBack: json.documentType !== 'passport' };
  }
  const m = p.match(/^\/v1\/verification\/([a-f0-9]+)(?:\/(document\/front|document\/back|liveness))?$/);
  if (m) {
    const sess = db.idv[m[1]];
    if (!sess || sess.userId !== u.id) fail(404, 'NOT_FOUND', 'Verification not found.');
    const rec = db.verifs.find((x) => x.id === sess.verifId);
    if (method === 'POST' && (m[2]?.startsWith('document') || m[2] === 'liveness')) {
      const kind = m[2] === 'liveness' ? 'selfie' : m[2] === 'document/front' ? 'doc_front' : 'doc_back';
      const file = form?.get?.('file');
      const evId = uuid();
      if (file) evPut(evId, await thumb(file));
      if (rec) {
        rec.evidence = rec.evidence.filter((e) => e.kind !== kind); // a retry replaces, never duplicates
        rec.evidence.push({ id: evId, kind, mime: 'image/jpeg', size_bytes: file?.size ?? 0, sha256: id(32), deleted_at: null, delete_after: addDays(30) });
        rec.session[kind === 'doc_front' ? 'front_at' : kind === 'doc_back' ? 'back_at' : 'liveness_at'] = now();
      }
      if (kind !== 'selfie') { save(); return { ok: true }; }
    }
    if (method === 'POST' && m[2] === 'liveness') {
      const o = OUTCOME[sess.scenario] ?? OUTCOME.pass;
      const vf = { state: o.state };
      if (o.state === 'VERIFIED') Object.assign(vf, { assuranceLevel: rec?.session?.assisted_by ? 'assisted' : 'enhanced', verifiedAt: now(), expiresAt: addDays(365) });
      if (o.state === 'FAILED') vf.code = o.code;
      if (rec) {
        rec.status = o.state;
        rec.reasonCodes = o.code ? [o.code] : [];
        rec.decisionBasis = 'engine';
        rec.decidedAt = now();
        rec.session.finalized_at = now();
        rec.checks = buildChecks(sess.scenario, { binding: 'device_bound', docType: sess.documentType, expiry: sess.profile?.expiryDate });
        transition(rec, 'IN_PROGRESS', o.state, 'system', 'policy', rec.reasonCodes);
        await audit('system', 'policy', 'verification.decided', 'verification', rec.id, { state: o.state, reasons: rec.reasonCodes, policy: POLICY });
        if (o.state === 'UNDER_REVIEW') {
          db.reviews.push({ id: uuid(), verificationId: rec.id, userId: u.id, openedAt: now(), reasonCodes: rec.reasonCodes, overridable: !!o.overridable, resolvedAt: null, resolution: null, reviewerId: null, reviewerReason: null, note: null });
          await audit('system', 'policy', 'review.opened', 'verification', rec.id, { reasons: rec.reasonCodes });
        }
        if (o.state === 'FAILED' && BLOCKING.has(o.code) && !blockedTypes(u.id).includes(sess.documentType)) {
          db.blocks.push({ id: uuid(), userId: u.id, documentType: sess.documentType, reasonCode: o.code, verificationId: rec.id, createdAt: now(), liftedAt: null, liftedBy: null, liftNote: null });
          await audit('system', 'policy', 'document.blocked', 'user', u.id, { documentType: sess.documentType, reason: o.code });
        }
      }
      u.verification = vf;
      sess.done = true;
      save();
      return { pending: false, status: status(u) };
    }
    if (method === 'GET') return { status: status(u) };
  }
  if (route === 'POST /dev/idv/deliver') return { ok: true };
  fail(404, 'NOT_FOUND', `The demo doesn’t handle ${route}.`);
}

// Calls run one at a time, so two calls in flight can never overwrite each other's changes in the shared store.
let lock = Promise.resolve();
export async function api(method, path, { token, json, form } = {}) {
  // a network round trip, so screens don't flash. The text message takes longer to "arrive".
  await sleep(method === 'GET' && path.startsWith('/dev/sms') ? 1800 : 250 + Math.random() * 350);
  const run = lock.then(() => handle(method, path, token, json, form));
  lock = run.catch(() => {});
  return run;
}

// Passkeys are simulated: the real prompt needs a server to check the signature.
export const passkeysSupported = () => true;
export async function createPasskey() { await sleep(700); return { id: id(), simulated: true }; }
export async function usePasskey() { await sleep(500); return { id: id(), simulated: true }; }

export async function toJpeg(file) { return file; }

/** Same shape as the real apiUpload: reports progress while the simulated upload runs. */
export async function apiUpload(path, { token, form, onProgress } = {}) {
  for (const f of [0.15, 0.45, 0.8]) { onProgress?.(f); await sleep(120); }
  const r = await api('POST', path, { token, form });
  onProgress?.(1);
  return r;
}
