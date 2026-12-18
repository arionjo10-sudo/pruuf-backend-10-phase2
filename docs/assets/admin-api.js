// Browser-only stand-in for the PRUUF staff API, used by the GitHub Pages build (npm run build:pages).
// The staff console (admin.js) runs unchanged on top of this. It reads the same store as the citizen demo
// (demo-store.js), so a failed attempt made in the citizen app appears here, and a reviewer decision made here
// changes what the citizen sees. The first time it runs it also adds a few invented past attempts so the
// dashboard is not empty. Nothing leaves the browser.

import { appealState, appealOverdue, appealStats, isHardFailure, APPEAL_HOURS, ApiError, db, save, sync, sleep, id, uuid, fail, now, addDays, pruufId, evGet, audit, verifyChain, OUTCOME, BLOCKING, THRESHOLDS, EXPLAIN, severityFor, riskScore, buildChecks, lastFour, POLICY } from './demo-store.js';
import { makePersona, samplePicture } from './samples.js';

export { ApiError };

const PASSWORD = 'pruuf-demo-pass-1';
const STAFF = [
  { id: 'adm-reviewer', email: 'reviewer@pruuf.test', name: 'Demo Reviewer', role: 'reviewer' },
  { id: 'adm-admin', email: 'admin@pruuf.test', name: 'Demo Admin', role: 'admin' },
];
const staffName = (sid) => STAFF.find((s) => s.id === sid)?.name ?? null;
const MIN = 60000, H = 3600000, D = 86400000;

// ---------------------------------------------------------------- first-run sample data
async function seed() {
  if (db.seeded) return;
  const T = (ms) => new Date(Date.now() - ms).toISOString();
  const people = ['F', 'M', 'F', 'M', 'F', 'M', 'M', 'F', 'M'].map((sx, i) => {
    const persona = makePersona(sx);
    const u = { id: pruufId(), phone: `+186855501${String(40 + i).padStart(2, '0')}`, devices: [], blocked: [], verification: { state: 'PENDING' }, attempts: 0, createdAt: T((9 - i) * D), seedPersona: persona };
    db.users[u.id] = u;
    return u;
  });
  const docNo = (p, t) => ({ national_id: p.idNumber, permit: p.permitNumber, passport: p.passportNumber }[t]);
  const title = (t) => t.toLowerCase().replace(/(^|[\s-])\w/g, (m) => m.toUpperCase());
  // oldest first, so the event log is in order
  const spec = [
    { u: 2, doc: 'permit', sc: 'face_mismatch', at: 4 * D, review: { res: 'reject', code: 'FACE_MISMATCH_CONFIRMED', note: 'Selfie and portrait clearly show different people. Rejected.', after: 3.9 * D }, purged: true },
    { u: 0, doc: 'permit', sc: 'unsupported', at: 2 * D + 3 * H, purged: true },
    { u: 6, doc: 'national_id', sc: 'face_mismatch', at: 2 * D, review: { res: 'approve', code: 'REVIEWER_CONFIRMED_MATCH', note: 'Same person, different hair length. Checked ID portrait.', after: 1.95 * D }, purged: true },
    { u: 7, doc: 'national_id', sc: 'pass', at: 2 * D - H },
    { u: 1, doc: 'national_id', sc: 'face_reject', at: D + 2 * H, lifted: 'Confirmed at the branch with the original ID in hand. Allowing one more try.', purged: true },
    { u: 8, doc: 'passport', sc: 'pass', at: D - 3 * H },
    { u: 3, doc: 'national_id', sc: 'expired', at: 5 * H },
    { u: 5, doc: 'passport', sc: 'unreadable', at: 3 * H },
    { u: 2, doc: 'national_id', sc: 'liveness_fail', at: 2 * H },
    { u: 4, doc: 'national_id', sc: 'face_mismatch', at: 50 * MIN },
    { u: 1, doc: 'passport', sc: 'duplicate', at: 38 * MIN },
    { u: 0, doc: 'national_id', sc: 'face_reject', at: 6 * MIN },
  ];
  const made = [];
  for (const s of spec) {
    const u = people[s.u], p = u.seedPersona, o = OUTCOME[s.sc];
    const expiry = s.sc === 'expired' ? '2023-03-03' : s.doc === 'permit' ? p.permitExpiry : p.expiry;
    const vid = uuid();
    const t0 = s.at;
    const kinds = s.doc === 'passport' ? ['doc_front', 'selfie'] : ['doc_front', 'doc_back', 'selfie'];
    const v = {
      id: vid, userId: u.id, status: o.state, reasonCodes: o.code ? [o.code] : [], decisionBasis: 'engine', decidedAt: T(t0 - 2 * MIN), createdAt: T(t0 + 4 * MIN), supersededAt: null, docType: s.doc, persona: p,
      identity: { first_name: title(p.given), last_name: title(p.surname), date_of_birth: p.dob, document_number: docNo(p, s.doc), document_expiry: expiry, document_type: s.doc, issuing_country: 'TT' },
      session: { id: id(8), provider: 'mock', document_type: s.doc, country_code: 'TT', device_binding_strength: 'device_bound', phone_verified_at: T(t0 + 9 * MIN), device_authenticated_at: T(t0 + 7 * MIN), created_at: T(t0 + 4 * MIN), front_at: T(t0 + 3 * MIN), back_at: s.doc === 'passport' ? null : T(t0 + 2.5 * MIN), liveness_at: T(t0 + 2 * MIN), finalized_at: T(t0 - 2 * MIN + 1000) },
      checks: buildChecks(s.sc, { docType: s.doc, expiry }),
      transitions: [
        { from_status: 'PENDING', to_status: 'IN_PROGRESS', actor_type: 'user', actor_id: u.id, reason_codes: [], note: null, created_at: T(t0 + 4 * MIN) },
        { from_status: 'IN_PROGRESS', to_status: o.state, actor_type: 'system', actor_id: 'policy', reason_codes: o.code ? [o.code] : [], note: null, created_at: T(t0 - 2 * MIN) },
      ],
      evidence: kinds.map((k) => ({ id: `seed|${vid}|${k}`, kind: k, mime: 'image/jpeg', size_bytes: 90000 + Math.floor(Math.random() * 60000), sha256: id(32), deleted_at: s.purged || s.review ? T(t0 - 5 * MIN) : null, delete_after: s.purged || s.review ? T(t0 - 5 * MIN) : addDays(30) })),
    };
    // a later attempt supersedes the earlier ones
    for (const old of db.verifs) if (old.userId === u.id && !old.supersededAt) old.supersededAt = v.createdAt;
    db.verifs.push(v);
    made.push(v);
    await audit('user', u.id, 'verification.started', 'verification', vid, { documentType: s.doc }, T(t0 + 4 * MIN));
    await audit('system', 'policy', 'verification.decided', 'verification', vid, { state: o.state, reasons: v.reasonCodes, policy: POLICY }, T(t0 - 2 * MIN));
    if (o.state === 'FAILED' && BLOCKING.has(o.code)) {
      const blk = { id: uuid(), userId: u.id, documentType: s.doc, reasonCode: o.code, verificationId: vid, createdAt: T(t0 - 2 * MIN), liftedAt: null, liftedBy: null, liftNote: null };
      if (s.lifted) Object.assign(blk, { liftedAt: T(D), liftedBy: 'adm-admin', liftNote: s.lifted });
      db.blocks.push(blk);
      await audit('system', 'policy', 'document.blocked', 'user', u.id, { documentType: s.doc, reason: o.code }, T(t0 - 2 * MIN));
      if (s.lifted) await audit('admin', 'adm-admin', 'document.block_lifted', 'user', u.id, { blockId: blk.id, documentType: s.doc }, T(D));
    }
    let state = { state: o.state, code: o.code };
    if (o.state === 'VERIFIED') state = { state: 'VERIFIED', assuranceLevel: 'enhanced', verifiedAt: v.decidedAt, expiresAt: addDays(300) };
    if (o.state === 'UNDER_REVIEW') {
      const rv = { id: uuid(), verificationId: vid, userId: u.id, openedAt: T(t0 - 2 * MIN), reasonCodes: v.reasonCodes, overridable: !!o.overridable, resolvedAt: null, resolution: null, reviewerId: null, reviewerReason: null, note: null };
      await audit('system', 'policy', 'review.opened', 'verification', vid, { reasons: v.reasonCodes }, T(t0 - 2 * MIN));
      if (s.review) {
        const at = T(s.review.after);
        Object.assign(rv, { resolvedAt: at, resolution: s.review.res, reviewerId: 'adm-reviewer', reviewerReason: s.review.code, note: s.review.note });
        v.decisionBasis = 'manual_review'; v.decidedAt = at;
        if (s.review.res === 'approve') {
          v.status = 'VERIFIED'; v.reasonCodes = [];
          state = { state: 'VERIFIED', assuranceLevel: 'enhanced', verifiedAt: at, expiresAt: addDays(300) };
        } else {
          v.status = 'FAILED'; v.reasonCodes = [s.review.code];
          state = { state: 'FAILED', code: s.review.code };
          db.blocks.push({ id: uuid(), userId: u.id, documentType: s.doc, reasonCode: s.review.code, verificationId: vid, createdAt: at, liftedAt: null, liftedBy: null, liftNote: null });
        }
        v.transitions.push({ from_status: 'UNDER_REVIEW', to_status: v.status, actor_type: 'admin', actor_id: 'adm-reviewer', reason_codes: v.reasonCodes, note: s.review.note, created_at: at });
        await audit('admin', 'adm-reviewer', 'review.resolved', 'verification', vid, { decision: s.review.res, reason: s.review.code }, at);
      }
      db.reviews.push(rv);
    }
    u.verification = state;
  }
  // two checks a member of staff helped with at a branch
  for (const [v, by] of [[made[3], 'adm-admin'], [made[9], 'adm-admin']]) {
    Object.assign(v.session, { assisted_by: by, assisted_by_name: staffName(by), device_binding_strength: 'staff_assisted' });
    if (v.status === 'VERIFIED') db.users[v.userId].verification.assuranceLevel = 'assisted';
  }
  // sample appeals on attempts that really failed above
  const mk = (v, note, o) => {
    const hours = o.hours ?? 0;
    db.appeals.push({ id: uuid(), verificationId: v.id, userId: v.userId, note, reasonCodes: v.reasonCodes, hard: isHardFailure(v.reasonCodes), openedAt: T(o.opened), dueAt: new Date(Date.now() - o.opened + APPEAL_HOURS * 3600000).toISOString(), resolvedAt: o.resolved ? T(o.resolved) : null, resolution: o.res ?? null, reviewerId: o.res ? (o.by ?? 'adm-reviewer') : null, reviewerReason: o.code ?? null, reviewerNote: o.rnote ?? null, retryUsedAt: o.retry ? T(o.retry) : null });
  };
  mk(made[7], 'My phone camera is cracked and the photos come out blurry.', { opened: 2.5 * H });
  mk(made[10], 'This is my own ID. I changed phones and started again.', { opened: 30 * MIN });
  mk(made[11], 'My ID photo is about ten years old, I look different now.', { opened: 4 * MIN });
  mk(made[4], 'The photo on my ID is old and the light was bad.', { opened: D, resolved: D - 2 * H, res: 'overturned', code: 'OLD_ID_PHOTO', rnote: 'Same person as the ID portrait, ten years older. Allowing a retry.', retry: 20 * H });
  mk(made[0], 'The picture is me, please check again.', { opened: 3.9 * D, resolved: 3.8 * D, res: 'upheld', code: 'MISMATCH_CONFIRMED', rnote: 'Reviewed again. The two faces are clearly different people.' });
  db.alerts = [
    { id: uuid(), kind: 'duplicate_document', severity: 'high', subject: 'a41f09c2d7e18b30', detail: { holderUserId: made[2]?.userId ?? 'user-1', lastAttemptByUserId: made[9]?.userId ?? 'user-2' }, count: 2, firstSeen: T(3 * H), lastSeen: T(25 * MIN), resolved: false },
    { id: uuid(), kind: 'sms_pumping_suspected', severity: 'high', subject: 'number-block', detail: { by: 'many numbers in one block', retryAfterSec: 3120 }, count: 14, firstSeen: T(5 * H), lastSeen: T(40 * MIN), resolved: false },
    { id: uuid(), kind: 'assist_volume', severity: 'medium', subject: 'adm-reviewer', detail: { who: 'reviewer@pruuf.test', codesInLastDay: 40 }, count: 1, firstSeen: T(D), lastSeen: T(D), resolved: true, resolvedBy: 'Demo Admin', resolvedAt: T(D - 2 * H), note: 'Busy open day at the counter. Normal.' },
  ];
  db.seeded = true;
  save();
}

// ---------------------------------------------------------------- helpers
function staff(token, roles) {
  const a = token && db.staff[token];
  if (!a) fail(401, 'UNAUTHENTICATED', 'Please sign in again.');
  if (!roles.includes(a.role)) fail(403, 'FORBIDDEN', 'Your role cannot do this.');
  return a;
}
const currentOf = (u) => u.verification?.state ?? 'PENDING';
const phoneLast4 = (userId) => lastFour(db.users[userId] ?? {});
const reviewerName = (rv) => staffName(rv.reviewerId);
const kindToPicture = { doc_front: 'front', doc_back: 'back', selfie: 'selfie' };
/** The account that already holds the document (in the demo: the first other verified person), next to the applicant. */
function duplicateSides(r, v) {
  if (!r.reasonCodes.includes('DUPLICATE_DOCUMENT')) return null;
  const holder = db.users[r.holderUserId] ?? Object.values(db.users).find((x) => x.id !== r.userId && x.verification?.state === 'VERIFIED');
  if (!holder) return null;
  r.holderUserId = holder.id;
  const hv = db.verifs.find((x) => x.userId === holder.id && !x.supersededAt);
  const side = (u, ver) => ({ userId: u.id, accountCreated: u.createdAt ?? null, phoneLast4: lastFour(u), status: ver?.status ?? u.verification?.state ?? null, verifiedAt: ver?.decidedAt ?? null, assurance: u.verification?.assuranceLevel ?? null, deviceBinding: 'device_bound', faceScore: ver?.checks?.find((c) => c.check_key === 'face_match')?.detail?.score ?? null, name: ver?.identity ? `${ver.identity.first_name} ${ver.identity.last_name}` : null, dateOfBirth: ver?.identity?.date_of_birth ?? null });
  const h = side(holder, hv), a = side(db.users[r.userId], v);
  return { holder: h, applicant: a, sameName: !!h.name && h.name.toLowerCase() === (a.name ?? '').toLowerCase(), sameDateOfBirth: !!h.dateOfBirth && h.dateOfBirth === a.dateOfBirth };
}
const movedTo = (v, to, actor, actorId, codes = [], note = null) => v.transitions.push({ from_status: v.status, to_status: to, actor_type: actor, actor_id: actorId, reason_codes: codes, note, created_at: now() });

function failureItem(v) {
  const codes = v.reasonCodes;
  const sc = (k) => v.checks.find((c) => c.check_key === k)?.detail?.score ?? null;
  return {
    id: v.id, userId: v.userId, phoneLast4: phoneLast4(v.userId), documentType: v.docType, reasonCodes: codes, severity: severityFor(codes), risk: riskScore(v.checks),
    decisionBasis: v.decisionBasis, decidedAt: v.decidedAt, current: !v.supersededAt,
    userFailures: db.verifs.filter((x) => x.userId === v.userId && x.status === 'FAILED').length,
    documentBlocked: db.blocks.some((b) => b.verificationId === v.id && !b.liftedAt),
    assistedBy: v.session?.assisted_by ? staffName(v.session.assisted_by) : null,
    appeal: (db.appeals.find((a) => a.verificationId === v.id) ? appealState(db.appeals.find((a) => a.verificationId === v.id)) : null), appealId: db.appeals.find((a) => a.verificationId === v.id)?.id ?? null,
    scores: { face: sc('face_match'), liveness: sc('liveness'), document: sc('document_consistency') },
  };
}
const blockRow = (b) => ({ id: b.id, document_type: b.documentType, reason_code: b.reasonCode, verification_id: b.verificationId, created_at: b.createdAt, lifted_at: b.liftedAt, lift_note: b.liftNote, lifted_by: staffName(b.liftedBy) });

// ---------------------------------------------------------------- the API
async function handle(method, path, token, json) {
  sync();
  await seed();
  const p = path.split('?')[0];
  const q = new URLSearchParams(path.split('?')[1] || '');
  const route = `${method} ${p}`;

  if (route === 'GET /dev/info') return { dev: true, demo: true, scenarios: Object.keys(OUTCOME), demoStaff: STAFF.map((s) => ({ email: s.email, password: PASSWORD, name: s.name, role: s.role })) };

  db.staffSec ||= {};
  const sec = (sid) => (db.staffSec[sid] ||= { pw: null, mfa: false, disabled: false, reset: null });
  const DEMO_CODE = '123456';
  const HINT = 'Demo only: any real code would come from your authenticator app. Type 123456 here.';
  const policy = (pw, email) => {
    if (pw.length < 12) fail(400, 'WEAK_PASSWORD', 'Use at least 12 characters.');
    if (/^(.)\1+$/.test(pw) || ['password1234', 'passwordpassword'].includes(pw.toLowerCase())) fail(400, 'WEAK_PASSWORD', 'That password is too common. Try a few unrelated words.');
    if (pw.toLowerCase().includes(email.split('@')[0])) fail(400, 'WEAK_PASSWORD', 'Do not use your email name in your password.');
  };

  if (route === 'POST /admin/v1/login/mfa') {
    const ch = db.mfaChallenges?.[json?.challenge];
    if (!ch) fail(401, 'UNAUTHENTICATED', 'That sign-in step expired. Start again.');
    if (json?.code !== DEMO_CODE) fail(401, 'UNAUTHENTICATED', 'That code is not right.');
    delete db.mfaChallenges[json.challenge];
    const a = STAFF.find((s) => s.id === ch.id);
    const t = id(24);
    db.staff[t] = { ...a };
    await audit('admin', a.id, 'admin.login', 'admin', a.id, { mfa: true });
    save();
    return { token: t, admin: { id: a.id, name: a.name, email: a.email, role: a.role } };
  }
  if (route === 'POST /admin/v1/reset') {
    const a = STAFF.find((s) => s.email === String(json?.email ?? '').toLowerCase());
    const code = String(json?.code ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const r = a && sec(a.id).reset;
    if (!r || r.code !== code || new Date(r.expiresAt) < new Date() || sec(a.id).disabled) fail(400, 'RESET_INVALID', 'That reset code is not valid, or it has expired.');
    policy(String(json?.newPassword ?? ''), a.email);
    sec(a.id).pw = json.newPassword; sec(a.id).reset = null;
    for (const [t, m] of Object.entries(db.staff)) if (m.id === a.id) delete db.staff[t];
    await audit('admin', a.id, 'admin.password_reset', 'admin', a.id);
    save();
    return { ok: true };
  }

  if (route === 'POST /admin/v1/login') {
    const a = STAFF.find((s) => s.email === String(json?.email ?? '').toLowerCase());
    if (!a || sec(a.id).disabled || json?.password !== (sec(a.id).pw ?? PASSWORD)) {
      await audit('admin', null, 'admin.login_failed', 'admin', a?.id ?? 'unknown');
      save();
      fail(401, 'UNAUTHENTICATED', 'Email or password is incorrect.');
    }
    if (sec(a.id).mfa) {
      const challenge = id(24);
      (db.mfaChallenges ||= {})[challenge] = { id: a.id };
      save();
      return { mfaRequired: true, challenge, demoHint: HINT };
    }
    const t = id(24);
    db.staff[t] = { ...a };
    await audit('admin', a.id, 'admin.login', 'admin', a.id);
    save();
    return { token: t, admin: { id: a.id, name: a.name, email: a.email, role: a.role } };
  }

  const P = '/admin/v1';
  if (route === `POST ${P}/logout`) { staff(token, ['reviewer', 'admin', 'auditor']); delete db.staff[token]; save(); return { ok: true }; }
  if (route === `GET ${P}/me`) {
    const a = staff(token, ['reviewer', 'admin', 'auditor']);
    return { id: a.id, name: a.name, email: a.email, role: a.role, mfaEnabled: sec(a.id).mfa, mfaRequired: false, mfaSetupRequired: false, mfaAvailable: true };
  }
  if (route === `POST ${P}/password`) {
    const a = staff(token, ['reviewer', 'admin', 'auditor']);
    if (json?.current !== (sec(a.id).pw ?? PASSWORD)) fail(401, 'UNAUTHENTICATED', 'Your current password is not correct.');
    policy(String(json?.next ?? ''), a.email);
    sec(a.id).pw = json.next;
    for (const [t, m] of Object.entries(db.staff)) if (m.id === a.id && t !== token) delete db.staff[t];
    await audit('admin', a.id, 'admin.password_changed', 'admin', a.id);
    save();
    return { ok: true };
  }
  if (route === `POST ${P}/mfa/start`) {
    const a = staff(token, ['reviewer', 'admin', 'auditor']);
    const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'.slice(0, 32);
    return { secret, otpauthUri: `otpauth://totp/PRUUF%20Verify:${encodeURIComponent(a.email)}?secret=${secret}&issuer=PRUUF%20Verify`, demoHint: HINT };
  }
  if (route === `POST ${P}/mfa/confirm`) {
    const a = staff(token, ['reviewer', 'admin', 'auditor']);
    if (json?.code !== DEMO_CODE) fail(400, 'MFA_CODE_WRONG', 'That code is not right.');
    sec(a.id).mfa = true;
    await audit('admin', a.id, 'admin.mfa_enabled', 'admin', a.id);
    save();
    return { ok: true };
  }
  if (route === `GET ${P}/alerts`) {
    staff(token, ['admin', 'auditor']);
    db.alerts ??= [];
    const r = q.get('resolved');
    return { alerts: db.alerts.filter((a) => r === null || a.resolved === (r === 'true')).sort((a, b) => new Date(b.lastSeen) - new Date(a.lastSeen)) };
  }
  let am;
  if ((am = route.match(/^POST \/admin\/v1\/alerts\/([^/]+)\/resolve$/))) {
    const a = staff(token, ['admin']);
    const al = (db.alerts ??= []).find((x) => x.id === am[1]);
    if (!al) fail(404, 'NOT_FOUND', 'Alert not found');
    if (al.resolved) fail(409, 'ALREADY_RESOLVED', 'This alert was already closed.');
    if (String(json?.note ?? '').trim().length < 5) fail(400, 'NOTE_REQUIRED', 'Write a short note about what you checked or did.');
    Object.assign(al, { resolved: true, resolvedBy: a.name, resolvedAt: new Date().toISOString(), note: String(json.note).trim() });
    await audit('admin', a.id, 'security.alert_closed', 'alert', al.id);
    save();
    return { ok: true };
  }
  if (route === `GET ${P}/staff`) {
    staff(token, ['admin']);
    return { staff: STAFF.map((m) => ({ id: m.id, name: m.name, email: m.email, role: m.role, disabled: sec(m.id).disabled, mfaEnabled: sec(m.id).mfa, locked: false })) };
  }
  let sm;
  if ((sm = route.match(/^POST \/admin\/v1\/staff\/([^/]+)\/(reset-code|reset-mfa|disable)$/))) {
    const a = staff(token, ['admin']);
    const target = STAFF.find((m) => m.id === sm[1]);
    if (!target) fail(404, 'NOT_FOUND', 'Staff member not found');
    if (target.id === a.id) fail(403, 'OWN_ACCOUNT', 'Another administrator must do this for your own account.');
    if (sm[2] === 'reset-code') {
      const ALPH = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
      const raw = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => ALPH[b % ALPH.length]).join('');
      const expiresAt = new Date(Date.now() + 30 * MIN).toISOString();
      sec(target.id).reset = { code: raw, expiresAt };
      await audit('admin', a.id, 'admin.reset_code_issued', 'admin', target.id);
      save();
      return { code: raw.replace(/(.{4})(?=.)/g, '$1-'), email: target.email, expiresAt };
    }
    if (sm[2] === 'reset-mfa') { sec(target.id).mfa = false; for (const [t, m] of Object.entries(db.staff)) if (m.id === target.id) delete db.staff[t]; await audit('admin', a.id, 'admin.mfa_reset', 'admin', target.id); save(); return { ok: true }; }
    sec(target.id).disabled = !!json?.disabled;
    if (json?.disabled) for (const [t, m] of Object.entries(db.staff)) if (m.id === target.id) delete db.staff[t];
    await audit('admin', a.id, json?.disabled ? 'admin.staff_disabled' : 'admin.staff_enabled', 'admin', target.id);
    save();
    return { ok: true };
  }
  if (route === `GET ${P}/funnel`) {
    staff(token, ['reviewer', 'admin', 'auditor']);
    const by = { PENDING: 0, IN_PROGRESS: 0, VERIFIED: 0, UNDER_REVIEW: 0, FAILED: 0, EXPIRED: 0, SUSPENDED: 0 };
    for (const u of Object.values(db.users)) by[currentOf(u)] = (by[currentOf(u)] ?? 0) + 1;
    return { byStatus: by, openReviews: db.reviews.filter((r) => !r.resolvedAt).length, appeals: appealStats(), alerts: { open: (db.alerts ?? []).filter((x) => !x.resolved).length, high: (db.alerts ?? []).filter((x) => !x.resolved && x.severity === 'high').length } };
  }

  if (route === `GET ${P}/reviews`) {
    staff(token, ['reviewer', 'admin']);
    const open = q.get('resolved') !== 'true';
    const cases = db.reviews.filter((r) => !!r.resolvedAt !== open).sort((a, b) => new Date(a.openedAt) - new Date(b.openedAt));
    return { cases: cases.map((r) => ({ id: r.id, userId: r.userId, openedAt: r.openedAt, reasonCodes: r.reasonCodes, overridable: r.overridable, resolvedAt: r.resolvedAt, resolution: r.resolution })) };
  }
  let m = p.match(/^\/admin\/v1\/reviews\/([\w-]+)$/);
  if (m && method === 'GET') {
    const a = staff(token, ['reviewer', 'admin']);
    const r = db.reviews.find((x) => x.id === m[1]);
    if (!r) fail(404, 'NOT_FOUND', 'Case not found');
    const v = db.verifs.find((x) => x.id === r.verificationId);
    await audit('admin', a.id, 'admin.viewed_case', 'review_case', r.id, { userId: r.userId });
    save();
    return { id: r.id, userId: r.userId, openedAt: r.openedAt, reasonCodes: r.reasonCodes, overridable: r.overridable, resolvedAt: r.resolvedAt, identity: v.identity, checks: v.checks, evidence: v.evidence, duplicate: duplicateSides(r, v) };
  }
  m = p.match(/^\/admin\/v1\/reviews\/([\w-]+)\/resolve$/);
  if (m && method === 'POST') {
    const a = staff(token, ['reviewer', 'admin']);
    const r = db.reviews.find((x) => x.id === m[1]);
    if (!r) fail(404, 'NOT_FOUND', 'Case not found');
    if (String(json?.note ?? '').trim().length < 10) fail(400, 'NOTE_REQUIRED', 'Write a note of at least 10 characters explaining the decision.');
    if (r.resolvedAt) fail(409, 'ALREADY_RESOLVED', 'This case was already resolved.');
    if (db.verifs.find((x) => x.id === r.verificationId)?.session?.assisted_by === a.id) fail(403, 'OWN_ASSISTED_CASE', 'You helped this person through the check, so another member of staff must decide it.');
    const isDup = r.reasonCodes.includes('DUPLICATE_DOCUMENT');
    if (isDup) {
      if (a.role !== 'admin') fail(403, 'ADMIN_ONLY', 'Only an administrator can decide a document claimed by two accounts.');
      if (json.decision === 'approve' && json.ownershipChecked !== true) fail(400, 'OWNERSHIP_CHECK_REQUIRED', 'Confirm you checked in person that this person owns the document.');
      if (json.decision === 'approve' && String(json.note).trim().length < 20) fail(400, 'NOTE_REQUIRED', 'Describe how ownership was proven (at least 20 characters).');
    } else if (json.decision === 'approve' && !r.overridable) fail(403, 'NOT_OVERRIDABLE', 'This case contains a control that cannot be overridden.');
    const v = db.verifs.find((x) => x.id === r.verificationId);
    const u = db.users[r.userId];
    const t = now();
    if (isDup && json.decision === 'approve') {
      duplicateSides(r, v);
      const hv = db.verifs.find((x) => x.userId === r.holderUserId && !x.supersededAt && x.status === 'VERIFIED');
      if (hv) { movedTo(hv, 'SUSPENDED', 'admin', a.id, ['DUPLICATE_OWNERSHIP_DISPUTE'], 'Another account proved ownership of this document.'); hv.status = 'SUSPENDED'; db.users[r.holderUserId].verification = { state: 'SUSPENDED' }; }
    }
    if (json.decision === 'approve') {
      movedTo(v, 'VERIFIED', 'admin', a.id, [], json.note);
      v.status = 'VERIFIED'; v.reasonCodes = [];
      u.verification = { state: 'VERIFIED', assuranceLevel: v.session?.assisted_by ? 'assisted' : 'enhanced', verifiedAt: t, expiresAt: addDays(365) };
    } else {
      movedTo(v, 'FAILED', 'admin', a.id, [json.reasonCode], json.note);
      v.status = 'FAILED'; v.reasonCodes = [json.reasonCode];
      u.verification = { state: 'FAILED', code: json.reasonCode };
      if (!db.blocks.some((b) => b.userId === u.id && b.documentType === v.docType && !b.liftedAt)) {
        db.blocks.push({ id: uuid(), userId: u.id, documentType: v.docType, reasonCode: json.reasonCode, verificationId: v.id, createdAt: t, liftedAt: null, liftedBy: null, liftNote: null });
        await audit('admin', a.id, 'document.blocked', 'user', u.id, { documentType: v.docType, reason: json.reasonCode });
      }
    }
    v.decisionBasis = 'manual_review'; v.decidedAt = t;
    for (const e of v.evidence) e.deleted_at = e.deleted_at ?? t;
    Object.assign(r, { resolvedAt: t, resolution: json.decision, reviewerId: a.id, reviewerReason: json.reasonCode, note: json.note });
    await audit('admin', a.id, 'review.resolved', 'verification', v.id, { decision: json.decision, reason: json.reasonCode });
    save();
    return { status: json.decision === 'approve' ? 'VERIFIED' : 'FAILED' };
  }

  m = p.match(/^\/admin\/v1\/evidence\/(.+)$/);
  if (m && method === 'GET') {
    const a = staff(token, ['reviewer', 'admin']);
    const evId = decodeURIComponent(m[1]);
    let blob = null, kind = null, owner = null;
    if (evId.startsWith('seed|')) {
      const [, vid, k] = evId.split('|');
      const v = db.verifs.find((x) => x.id === vid);
      if (!v || v.evidence.find((e) => e.id === evId)?.deleted_at) fail(404, 'NOT_FOUND', 'Evidence not available');
      blob = await samplePicture(kindToPicture[k], v.docType, v.persona); kind = k; owner = v.userId;
    } else {
      const v = db.verifs.find((x) => x.evidence.some((e) => e.id === evId));
      const ev = v?.evidence.find((e) => e.id === evId);
      const url = evGet(evId);
      if (!ev || ev.deleted_at || !url) fail(404, 'NOT_FOUND', 'Evidence not available');
      blob = await (await fetch(url)).blob(); kind = ev.kind; owner = v.userId;
    }
    await audit('admin', a.id, 'admin.viewed_evidence', 'evidence', evId, { kind, userId: owner });
    save();
    return { ok: true, blob: async () => blob };
  }

  if (route === `POST ${P}/assist`) {
    const a = staff(token, ['reviewer', 'admin']);
    const ALPH = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    const raw = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => ALPH[b % ALPH.length]).join('');
    const c = { code: raw, adminId: a.id, staffName: a.name, createdAt: now(), expiresAt: new Date(Date.now() + 15 * MIN).toISOString(), usedAt: null, userId: null };
    db.assistCodes.push(c);
    await audit('admin', a.id, 'assist.code_created', 'admin', a.id, { expiresAt: c.expiresAt });
    save();
    return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expiresAt: c.expiresAt };
  }
  if (route === `GET ${P}/assisted`) {
    staff(token, ['reviewer', 'admin']);
    const rows = db.verifs.filter((v) => v.session?.assisted_by).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    const byStaff = {};
    for (const v of rows) { const n = staffName(v.session.assisted_by) ?? 'Staff'; byStaff[n] = (byStaff[n] ?? 0) + 1; }
    return { items: rows.map((v) => ({ id: v.session.id, userId: v.userId, documentType: v.docType, startedAt: v.createdAt, status: v.status, reasonCodes: v.reasonCodes, staff: staffName(v.session.assisted_by) ?? 'Staff', staffId: v.session.assisted_by })), byStaff };
  }

  if (route === `GET ${P}/appeals`) {
    staff(token, ['reviewer', 'admin']);
    const open = q.get('resolved') !== 'true';
    const list = db.appeals.filter((a) => !!a.resolvedAt !== open).sort((a, b) => (open ? new Date(a.dueAt) - new Date(b.dueAt) : new Date(b.resolvedAt) - new Date(a.resolvedAt)));
    return {
      appeals: list.map((a) => { const v = db.verifs.find((x) => x.id === a.verificationId); return { id: a.id, verificationId: a.verificationId, userId: a.userId, phoneLast4: phoneLast4(a.userId), documentType: v?.docType, reasonCodes: a.reasonCodes, hard: a.hard, openedAt: a.openedAt, dueAt: a.dueAt, overdue: appealOverdue(a), state: appealState(a), resolvedAt: a.resolvedAt }; }),
      stats: appealStats(),
    };
  }
  m = p.match(/^\/admin\/v1\/appeals\/([\w-]+)$/);
  if (m && method === 'GET') {
    const adm = staff(token, ['reviewer', 'admin']);
    const a = db.appeals.find((x) => x.id === m[1]);
    if (!a) fail(404, 'NOT_FOUND', 'Appeal not found');
    const v = db.verifs.find((x) => x.id === a.verificationId);
    await audit('admin', adm.id, 'admin.viewed_appeal', 'appeal', a.id, { userId: a.userId });
    save();
    return {
      id: a.id, verificationId: a.verificationId, userId: a.userId, phoneLast4: phoneLast4(a.userId), note: a.note, reasonCodes: a.reasonCodes,
      explanations: Object.fromEntries(a.reasonCodes.map((c) => [c, EXPLAIN[c] ?? 'No description for this code.'])),
      hard: a.hard, state: appealState(a), openedAt: a.openedAt, dueAt: a.dueAt, overdue: appealOverdue(a), resolvedAt: a.resolvedAt,
      reviewer: a.reviewerId ? staffName(a.reviewerId) : null, reviewerReasonCode: a.reviewerReason, reviewerNote: a.reviewerNote, retryUsed: !!a.retryUsedAt,
      checks: v?.checks ?? [], evidence: v?.evidence ?? [],
      otherAttempts: db.verifs.filter((x) => x.userId === a.userId && x.id !== a.verificationId).sort((x, y) => new Date(x.createdAt) - new Date(y.createdAt)).map((x) => ({ status: x.status, reasonCodes: x.reasonCodes, decidedAt: x.decidedAt })),
    };
  }
  m = p.match(/^\/admin\/v1\/appeals\/([\w-]+)\/resolve$/);
  if (m && method === 'POST') {
    const adm = staff(token, ['reviewer', 'admin']);
    const a = db.appeals.find((x) => x.id === m[1]);
    if (!a) fail(404, 'NOT_FOUND', 'Appeal not found');
    if (String(json?.note ?? '').trim().length < 10) fail(400, 'NOTE_REQUIRED', 'Write a note of at least 10 characters explaining the decision.');
    if (a.resolvedAt) fail(409, 'ALREADY_RESOLVED', 'This appeal was already decided.');
    if (db.verifs.find((x) => x.id === a.verificationId)?.session?.assisted_by === adm.id) fail(403, 'OWN_ASSISTED_CASE', 'You helped this person through the check, so another member of staff must decide it.');
    if (json.decision === 'overturn' && a.hard && adm.role !== 'admin') fail(403, 'ADMIN_REQUIRED', 'This failure is a hard control. Only an admin can overturn it.');
    const resolution = json.decision === 'overturn' ? 'overturned' : 'upheld';
    Object.assign(a, { resolvedAt: now(), resolution, reviewerId: adm.id, reviewerReason: json.reasonCode, reviewerNote: json.note });
    let lifted = 0;
    if (resolution === 'overturned') for (const b of db.blocks) if (b.verificationId === a.verificationId && !b.liftedAt) { Object.assign(b, { liftedAt: now(), liftedBy: adm.id, liftNote: `Appeal overturned: ${json.note}` }); lifted++; }
    await audit('admin', adm.id, `appeal.${resolution}`, 'verification', a.verificationId, { appealId: a.id, userId: a.userId, reasonCode: json.reasonCode, blocksLifted: lifted });
    save();
    return { state: resolution, blocksLifted: lifted };
  }

  if (route === `GET ${P}/failures`) {
    staff(token, ['reviewer', 'admin']);
    const limit = Number(q.get('limit') || 200);
    const rows = db.verifs.filter((v) => v.status === 'FAILED').sort((a, b) => new Date(b.decidedAt) - new Date(a.decidedAt)).slice(0, limit);
    const items = rows.map(failureItem);
    const byReason = {};
    for (const it of items) for (const c of it.reasonCodes) byReason[c] = (byReason[c] ?? 0) + 1;
    const bySeverity = { critical: 0, high: 0, medium: 0, low: 0 };
    for (const it of items) bySeverity[it.severity]++;
    const dayAgo = Date.now() - D;
    return {
      items,
      summary: {
        total: items.length, last24h: items.filter((i) => i.decidedAt && new Date(i.decidedAt).getTime() >= dayAgo).length,
        repeatUsers: new Set(items.filter((i) => i.userFailures > 1).map((i) => i.userId)).size,
        activeBlocks: db.blocks.filter((b) => !b.liftedAt).length, byReason, bySeverity,
      },
    };
  }
  m = p.match(/^\/admin\/v1\/failures\/([\w-]+)$/);
  if (m && method === 'GET') {
    const a = staff(token, ['reviewer', 'admin']);
    const v = db.verifs.find((x) => x.id === m[1] && x.status === 'FAILED');
    if (!v) fail(404, 'NOT_FOUND', 'Failed attempt not found');
    const u = db.users[v.userId];
    const rv = db.reviews.find((r) => r.verificationId === v.id && r.resolvedAt);
    await audit('admin', a.id, 'admin.viewed_failure', 'verification', v.id, { userId: v.userId });
    save();
    return {
      id: v.id, userId: v.userId, phoneLast4: phoneLast4(v.userId), userCreated: u?.createdAt ?? v.createdAt,
      reasonCodes: v.reasonCodes, explanations: Object.fromEntries(v.reasonCodes.map((c) => [c, EXPLAIN[c] ?? 'No description for this code.'])),
      severity: severityFor(v.reasonCodes), risk: riskScore(v.checks), decisionBasis: v.decisionBasis, decidedAt: v.decidedAt, createdAt: v.createdAt,
      policyVersion: POLICY, current: !v.supersededAt, thresholds: THRESHOLDS,
      checks: v.checks, transitions: v.transitions, session: v.session, evidence: v.evidence,
      review: rv ? { opened_at: rv.openedAt, reason_codes: rv.reasonCodes, resolved_at: rv.resolvedAt, resolution: rv.resolution, reviewer_reason_code: rv.reviewerReason, note: rv.note, reviewer: reviewerName(rv) } : null,
      history: db.verifs.filter((x) => x.userId === v.userId).sort((x, y) => new Date(x.createdAt) - new Date(y.createdAt)).map((x) => ({ id: x.id, status: x.status, reason_codes: x.reasonCodes, decided_at: x.decidedAt, created_at: x.createdAt, document_type: x.docType })),
      blocks: db.blocks.filter((b) => b.userId === v.userId).sort((x, y) => new Date(x.createdAt) - new Date(y.createdAt)).map(blockRow),
      appeal: (() => { const a = db.appeals.find((x) => x.verificationId === v.id); return a ? { id: a.id, note: a.note, hard: a.hard, openedAt: a.openedAt, dueAt: a.dueAt, resolvedAt: a.resolvedAt, state: appealState(a), reviewerReasonCode: a.reviewerReason, reviewerNote: a.reviewerNote } : null; })(),
      identityKept: false,
    };
  }
  m = p.match(/^\/admin\/v1\/blocks\/([\w-]+)\/lift$/);
  if (m && method === 'POST') {
    const a = staff(token, ['admin']);
    const b = db.blocks.find((x) => x.id === m[1]);
    if (!b) fail(404, 'NOT_FOUND', 'Block not found');
    if (String(json?.note ?? '').trim().length < 10) fail(400, 'NOTE_REQUIRED', 'Write a reason of at least 10 characters.');
    if (b.liftedAt) fail(409, 'ALREADY_LIFTED', 'This block was already lifted.');
    Object.assign(b, { liftedAt: now(), liftedBy: a.id, liftNote: json.note });
    await audit('admin', a.id, 'document.block_lifted', 'user', b.userId, { blockId: b.id, documentType: b.documentType });
    save();
    return { lifted: true };
  }

  m = p.match(/^\/admin\/v1\/users\/(PRF-[0-9A-Z-]+)\/(suspend|reinstate)$/);
  if (m && method === 'POST') {
    const a = staff(token, ['admin']);
    if (String(json?.reason ?? '').trim().length < 10) fail(400, 'NOTE_REQUIRED', 'Write a reason of at least 10 characters.');
    const u = db.users[m[1]];
    if (!u || u.verification.state === 'PENDING' || u.verification.state === 'IN_PROGRESS') fail(404, 'NOT_FOUND', 'No verification record');
    if (m[2] === 'suspend') {
      if (u.verification.state !== 'VERIFIED') fail(409, 'ILLEGAL_STATE', 'Only a verified record can be suspended.');
      u.verification = { ...u.verification, state: 'SUSPENDED' };
      for (const [t, s] of Object.entries(db.sessions)) if (s.userId === u.id) delete db.sessions[t];
    } else {
      if (u.verification.state !== 'SUSPENDED') fail(409, 'ILLEGAL_STATE', 'Only a suspended record can be reinstated.');
      const expired = u.verification.expiresAt && new Date(u.verification.expiresAt) <= new Date();
      u.verification = { ...u.verification, state: expired ? 'EXPIRED' : 'VERIFIED' };
    }
    await audit('admin', a.id, m[2] === 'suspend' ? 'user.suspended' : 'user.reinstated', 'user', u.id, { reason: json.reason });
    save();
    return { status: u.verification.state };
  }
  if (route === `POST ${P}/users/lookup`) {
    const a = staff(token, ['admin']);
    const d = String(json?.phone ?? '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
    if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(d)) fail(400, 'INVALID_PHONE', 'Enter a valid mobile number.');
    const u = Object.values(db.users).find((x) => x.phone === `+1${d}`);
    await audit('admin', a.id, 'admin.user_lookup', 'user', u?.id ?? 'none');
    save();
    if (!u) fail(404, 'NOT_FOUND', 'No such user');
    return { userId: u.id, phoneLast4: lastFour(u), createdAt: u.createdAt };
  }

  if (route === `GET ${P}/audit`) {
    const a = staff(token, ['admin', 'auditor']);
    const limit = Number(q.get('limit') || 100);
    const entries = db.audit.slice(-limit).reverse();
    await audit('admin', a.id, 'admin.viewed_audit');
    save();
    return { entries };
  }
  if (route === `GET ${P}/audit/verify`) { staff(token, ['admin', 'auditor']); return verifyChain(); }

  fail(404, 'NOT_FOUND', `The demo doesn’t handle ${route}.`);
}

let lock = Promise.resolve(); // one call at a time, so the shared store is never overwritten mid-change
export async function api(method, path, { token, json } = {}) {
  await sleep(120 + Math.random() * 180);
  const run = lock.then(() => handle(method, path, token, json));
  lock = run.catch(() => {});
  return run;
}
