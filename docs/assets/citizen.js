import { api as rawApi, apiUpload as rawUpload, ApiError, createPasskey, usePasskey, passkeysSupported } from './api.js';
import { connectionIsSlow, preparePhoto, checkPhoto, tipFor, withRetry, kb } from './lowband.js';
import { side } from './side.js';
import { NOTICE_VERSION, NOTICE_DATE, CONSENT_TEXT, noticeSections, summaryRows } from './notice.js';
import { RULES_VERSION, RULES_DATE, ruleSections } from './rules.js';
import { makePersona, samplePicture } from './samples.js';
import { phoneDigits, fmtPhone, formatAsTyped, prettyMasked } from './format.js';

const $app = document.getElementById('app');
// Every call the app makes goes through here, so the activity panel can show it.
const api = async (method, path, opts) => {
  try { const res = await rawApi(method, path, opts); side.log(method, path, res, null, opts); return res; }
  catch (e) { side.log(method, path, null, e, opts); throw e; }
};
const upload = async (path, opts) => {
  try { const res = await rawUpload(path, opts); side.log('POST', path, res, null, opts); return res; }
  catch (e) { side.log('POST', path, null, e, opts); throw e; }
};
const S = { token: sessionStorage.getItem('pruuf.token') || null, phone: '', challenge: null, me: null, idv: null, docType: 'national_id', needsBack: false, dev: null, scenario: 'pass', userId: null };
const STEPS = ['phone', 'passkey', 'id', 'result'];
const STEP_NAMES = ['Phone', 'Device', 'ID check', 'Done'];
// A partner (relying party) can send people here and get them back afterwards. Only known partners are honoured.
const PARTNERS = { coralwind: { name: 'Coralwind Bank', back: (userId) => `/bank/decision?ref=${encodeURIComponent(userId)}` } };
{
  const p = new URLSearchParams(location.search).get('partner');
  try { if (p && PARTNERS[p]) sessionStorage.setItem('pruuf.partner', p); } catch {}
}
const partner = () => { try { return PARTNERS[sessionStorage.getItem('pruuf.partner')] ?? null; } catch { return null; } };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
let timers = [];
const clearTimers = () => { timers.forEach(clearInterval); timers = []; };

const svg = (inner, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
const ICON = {
  phone: svg('<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>'),
  key: svg('<circle cx="8" cy="12" r="3.5"/><path d="M11.5 12H21M17 12v3M20 12v2"/>'),
  id: svg('<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><circle cx="8.5" cy="11" r="2"/><path d="M5.5 16c.6-1.6 1.7-2.3 3-2.3s2.4.7 3 2.3M14 10h5M14 13.5h4"/>'),
  car: svg('<path d="M4 15l1.6-5.2a2 2 0 0 1 1.9-1.3h9a2 2 0 0 1 1.9 1.3L20 15"/><rect x="3" y="15" width="18" height="4" rx="1.5"/><path d="M6.5 17h.01M17.5 17h.01"/>'),
  book: svg('<path d="M6 3.5h11a1.5 1.5 0 0 1 1.5 1.5v15H7.5A1.5 1.5 0 0 1 6 18.5z"/><path d="M6 18.5A1.5 1.5 0 0 1 7.5 17h11"/><circle cx="12.25" cy="9" r="2.2"/>'),
  face: svg('<circle cx="12" cy="12" r="9"/><path d="M8.5 10v1M15.5 10v1M8.5 15c1 1.2 2.2 1.8 3.5 1.8s2.5-.6 3.5-1.8"/>'),
  lock: svg('<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5M12 14.5v2.5"/>'),
  camera: svg('<path d="M4 8.5h3l1.5-2.5h7L17 8.5h3a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9.5a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.5"/>'),
  mail: svg('<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="m4 7.5 8 6 8-6"/>'),
};

const LOGO = '<i class="mark"><svg viewBox="0 0 26 28" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 6v7c0 6 4.2 10.4 10 13 5.8-2.6 10-7 10-13V6z"/><path d="m8.5 13.5 3.2 3.2 6-6.4"/></svg></i>';

const CHEV = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>';
// ---------------------------------------------------------------- assisted mode (a staff member helps at a branch)
const helperName = () => S.me?.assisted?.staffName ?? S.assist?.staffName ?? null;
function assistBanner() {
  if (S.assistError) return `<div class="assist bad" role="status">${esc(S.assistError)}</div>`;
  const n = helperName();
  return n ? `<div class="assist" role="status"><b>Assisted by ${esc(n)}</b><span>The person being verified must read, agree and type their own code.</span></div>` : '';
}
function endAssist() {
  S.assist = null; S.assistError = null;
  try { const u = new URL(location.href); u.searchParams.delete('assist'); history.replaceState(null, '', u); } catch {}
}

function screen({ step, title, lead, html = '', foot = '', onMount, back, pipe }) {
  clearTimers();
  if (pipe) side.step(pipe);
  const idx = STEPS.indexOf(step);
  $app.innerHTML = `<div class="top"><button class="back" id="back" aria-label="Back" ${back ? '' : 'disabled'}>${CHEV}</button><div class="logo">${LOGO}PRUUF Verify</div><button class="startover" id="startover">Start over</button></div>
  <div class="dots" role="progressbar" aria-label="Step ${Math.max(1, idx + 1)} of 4: ${STEP_NAMES[Math.max(0, idx)]}" aria-valuemin="1" aria-valuemax="4" aria-valuenow="${Math.max(1, idx + 1)}">${STEPS.map((_, i) => `<b class="${i < idx || step === 'result' ? 'done' : i === idx ? 'on' : ''}"></b>`).join('')}</div>
  ${assistBanner()}<main class="body" id="main">${title ? `<h1 tabindex="-1">${title}</h1>` : ''}${lead ? `<p class="lead">${lead}</p>` : ''}${html}</main><div class="foot">${foot}<button class="plink" type="button" id="plink">Privacy notice</button><button class="plink" type="button" id="rlink">Rules of use</button></div>`;
  $app.querySelector('#plink').onclick = () => openNotice();
  $app.querySelector('#rlink').onclick = () => openRules();
  $app.querySelector('#back').onclick = () => back?.();
  $app.querySelector('#startover').onclick = startOver;
  onMount?.($app);
  // Move focus to the new screen's heading so screen readers announce it, unless the screen focused a field itself.
  const a = document.activeElement;
  if (!a || a === document.body || !$app.contains(a) || a.id === 'back') ($app.querySelector('main h1, main h2') )?.focus?.({ preventScroll: true });
}
async function startOver() {
  try {
    if (S.token && S.dev) await api('POST', '/dev/restart', { token: S.token });
    if (S.token) await api('POST', '/v1/auth/logout', { token: S.token });
  } catch { /* already signed out */ }
  saveToken(null);
  side.reset();
  Object.assign(S, { phone: '', challenge: null, me: null, idv: null, docType: 'national_id', needsBack: false, userId: null, binding: null, persona: null });
  welcome();
}
const errBox = (m) => `<div class="err" role="alert">${esc(m)}</div>`;
function showErr(msg) {
  document.querySelector('.err')?.remove();
  document.querySelector('.body')?.insertAdjacentHTML('beforeend', errBox(msg));
}
async function busy(btn, fn) {
  const t = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span class="btnspin"></span>Please wait';
  try { return await fn(); } finally { if (btn.isConnected) { btn.disabled = false; btn.innerHTML = t; } }
}
const saveToken = (t) => { S.token = t; t ? sessionStorage.setItem('pruuf.token', t) : sessionStorage.removeItem('pruuf.token'); };
const fmtDate = (s) => (s ? new Date(s).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }) : '—');
const fullPhone = (v) => phoneDigits(v);

// ---------------------------------------------------------------- welcome / phone
const HERO = '';

// ---------------------------------------------------------------- privacy notice
const noticeOpts = () => ({ retentionDays: S.retentionDays ?? 30, partner: partner() });
const renderBody = (body) => body.map((b) => (Array.isArray(b) ? `<ul>${b.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : `<p>${esc(b)}</p>`)).join('');

/** The full notice as a sheet over whatever screen the person is on, so they never lose their place. */
function openNotice() {
  $app.querySelector('.sheet')?.remove();
  const sheet = document.createElement('div');
  sheet.className = 'sheet';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-label', 'Privacy notice');
  sheet.innerHTML = `<div class="sheethead"><b>Privacy notice</b><button class="x" id="closenotice" aria-label="Close">✕</button></div>
    <div class="sheetbody" tabindex="0" aria-label="Privacy notice text"><p class="lead">How PRUUF Verify uses your information, in plain words.</p>
    ${noticeSections(noticeOpts()).map((n) => `<h2>${esc(n.title)}</h2>${renderBody(n.body)}`).join('')}
    <p class="ver">Version ${esc(NOTICE_VERSION)} · ${esc(NOTICE_DATE)}</p>
    ${S.dev ? '<p class="ver">Sample text for the demo. A lawyer must review it before real people use it.</p>' : ''}</div>
    <div class="foot"><button class="btn" id="donenotice">Close</button></div>`;
  $app.appendChild(sheet);
  const close = () => sheet.remove();
  sheet.querySelector('#closenotice').onclick = close;
  sheet.querySelector('#donenotice').onclick = close;
  sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  sheet.querySelector('#donenotice').focus({ preventScroll: true });
}

/** Acceptable use and fees, as a sheet like the privacy notice. */
function openRules() {
  $app.querySelector('.sheet')?.remove();
  const sheet = document.createElement('div');
  sheet.className = 'sheet';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-label', 'Rules of use');
  sheet.innerHTML = `<div class="sheethead"><b>Rules of use</b><button class="x" id="closerules" aria-label="Close">✕</button></div>
    <div class="sheetbody" tabindex="0" aria-label="Rules of use text"><p class="lead">What we ask of you, and what to expect from us.</p>
    ${ruleSections().map((n) => `<h2>${esc(n.title)}</h2>${renderBody(n.body)}`).join('')}
    <p class="ver">Version ${esc(RULES_VERSION)} · ${esc(RULES_DATE)}</p>
    ${S.dev ? '<p class="ver">Sample text for the demo. A lawyer must review it before real people use it.</p>' : ''}</div>
    <div class="foot"><button class="btn" id="donerules">Close</button></div>`;
  $app.appendChild(sheet);
  const close = () => sheet.remove();
  sheet.querySelector('#closerules').onclick = close;
  sheet.querySelector('#donerules').onclick = close;
  sheet.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  sheet.querySelector('#donerules').focus({ preventScroll: true });
}

function welcome() {
  screen({
    step: 'phone',
    pipe: 1,
    title: partner() ? `${partner().name} asked you to verify your identity` : 'Prove who you are, once.',
    lead: partner() ? `Verify once with PRUUF. ${partner().name} will only learn whether you’re verified, not see your ID. It takes about three minutes.` : 'Verify your identity with your phone, your national ID and a quick selfie. It takes about three minutes.',
    html: `${HERO}<div class="cards">
      <div class="opt flat"><div><b>Your phone number</b><small>We text you a 6-digit code</small></div><em>1</em></div>
      ${helperName() ? `<div class="opt flat"><div><b>Help from ${esc(helperName())}</b><small>No passkey on this shared device. Staff stay with you.</small></div><em>2</em></div>` : '<div class="opt flat"><div><b>This device</b><small>A passkey (fingerprint, face or screen lock)</small></div><em>2</em></div>'}
      <div class="opt flat"><div><b>Your ID and a selfie</b><small>National ID, driver's permit or passport</small></div><em>3</em></div></div>
      <div class="before"><h2>Before you start</h2>
        ${summaryRows(noticeOpts()).map((r) => `<details class="nt"><summary><b>${esc(r.title)}</b><span>${esc(r.short)}</span></summary><div class="ntb">${renderBody(noticeSections(noticeOpts()).find((n) => n.id === r.id).body)}</div></details>`).join('')}
        <button class="linkbtn" type="button" id="fullnotice">Read the full privacy notice</button></div>
      <label class="check"><input type="checkbox" id="consent"> <span>${esc(CONSENT_TEXT)}</span></label>`,
    foot: `<button class="btn" id="go" disabled>I agree and continue</button>`,
    onMount: (r) => {
      const c = r.querySelector('#consent'), g = r.querySelector('#go');
      c.onchange = () => (g.disabled = !c.checked);
      r.querySelector('#fullnotice').onclick = openNotice;
      g.onclick = () => phoneScreen();
    },
  });
}

function phoneScreen(error) {
  screen({
    step: 'phone',
    pipe: 2,
    back: welcome,
    title: 'Your mobile number',
    lead: 'We’ll send a 6-digit code by text message.',
    html: `<div class="field"><label for="ph">Mobile number</label><div class="phone" id="phw"><span>+1</span><input id="ph" type="tel" inputmode="tel" autocomplete="tel-national" placeholder="(868) 555-0142" value="${esc(fmtPhone(S.phone))}"><i class="tick">${svg('<path d="m5 12.5 4.5 4.5L19 7.5"/>')}</i></div></div>${error ? errBox(error) : ''}
      <p class="note">${ICON.lock}<span>Standard message rates may apply. We never share your number.</span></p>`,
    foot: `<button class="btn" id="send">Send code</button>`,
    onMount: (r) => {
      const ph = r.querySelector('#ph'), b = r.querySelector('#send'), w = r.querySelector('#phw');
      const sync = () => w.classList.toggle('ok', phoneDigits(ph.value).length === 10);
      sync();
      ph.focus();
      ph.addEventListener('input', () => { formatAsTyped(ph); sync(); });
      const go = () => busy(b, async () => {
        S.phone = phoneDigits(ph.value);
        try {
          const res = await api('POST', '/v1/auth/otp/request', { json: { phone: fullPhone(S.phone), consent: true, noticeVersion: NOTICE_VERSION } });
          S.challenge = res;
          codeScreen();
        } catch (e) { showErr(e.code === 'INVALID_PHONE' ? 'Enter your full 10-digit mobile number, area code first.' : e.message); }
      });
      b.onclick = go;
      ph.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    },
  });
}

// ---------------------------------------------------------------- code
function codeScreen() {
  const c = S.challenge;
  const len = c.codeLength || 6;
  screen({
    step: 'phone',
    pipe: 2,
    back: () => phoneScreen(),
    title: 'Enter the code',
    lead: `We sent a ${len}-digit code to <b class="nowrap">${esc(prettyMasked(c.maskedPhone))}</b>.`,
    html: `<div class="otp" id="otp">${Array.from({ length: len }, (_, i) => `<input inputmode="numeric" maxlength="1" autocomplete="${i ? 'off' : 'one-time-code'}" aria-label="Digit ${i + 1}">`).join('')}</div>
      <div class="center sm"><span class="mut" id="resend"></span></div>`,
    foot: `<button class="btn ghost" id="change">Use a different number</button>`,
    onMount: (r) => {
      const ins = [...r.querySelectorAll('#otp input')];
      const otp = r.querySelector('#otp');
      ins[0].focus();
      const value = () => ins.map((i) => i.value).join('');
      const submit = async () => {
        if (value().length !== len) return;
        ins.forEach((i) => (i.disabled = true));
        try {
          const v = await api('POST', '/v1/auth/otp/verify', { json: { challengeId: c.challengeId, code: value(), assistCode: S.assist?.code } });
          saveToken(v.sessionToken);
          S.userId = v.userId;
          otp.classList.add('ok');
          await sleep(450);
          route();
        } catch (e) {
          ins.forEach((i) => { i.disabled = false; i.value = ''; });
          otp.classList.remove('bad'); void otp.offsetWidth; otp.classList.add('bad');
          ins[0].focus();
          if (e.code === 'OTP_LOCKED' || e.code === 'OTP_EXPIRED') showErr(e.message + ' Request a new code.');
          else showErr(e.code === 'OTP_INVALID' ? `That code isn’t right. ${e.extra.attemptsLeft ?? ''} ${e.extra.attemptsLeft === 1 ? 'try' : 'tries'} left.` : e.message);
        }
      };
      ins.forEach((el, i) => {
        el.oninput = () => { el.value = el.value.replace(/\D/g, '').slice(-1); if (el.value && ins[i + 1]) ins[i + 1].focus(); submit(); };
        el.addEventListener('keydown', (e) => { if (e.key === 'Backspace' && !el.value && ins[i - 1]) ins[i - 1].focus(); });
        el.onpaste = (e) => { const d = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, len); if (!d) return; e.preventDefault(); [...d].forEach((ch, k) => (ins[k].value = ch)); ins[Math.min(d.length, len - 1)].focus(); submit(); };
      });
      r.querySelector('#change').onclick = () => phoneScreen();
      // resend countdown
      let left = c.resendAfterSec ?? 30;
      const rs = r.querySelector('#resend');
      const tick = () => {
        rs.innerHTML = left > 0 ? `Resend code in <b class="mono">0:${String(left).padStart(2, '0')}</b>` : '<button class="link" id="rs">Resend code</button>';
        const b = rs.querySelector('#rs');
        if (b) b.onclick = async () => { try { S.challenge = await api('POST', '/v1/auth/otp/request', { json: { phone: fullPhone(S.phone), consent: true, noticeVersion: NOTICE_VERSION } }); codeScreen(); } catch (e) { showErr(e.message); } };
        left--;
      };
      tick();
      timers.push(setInterval(() => left >= -1 && tick(), 1000));
      devSmsPeek(r, ins, submit);
    },
  });
}

/** Development only: shows the text message the phone would have received, as a banner you can tap. */
async function devSmsPeek(root, ins, submit) {
  if (!S.dev) return;
  await sleep(1600);
  try {
    const m = await api('GET', `/dev/sms?phone=${encodeURIComponent(fullPhone(S.phone))}`);
    if (!root.isConnected || !m.code) return;
    const el = document.createElement('button');
    el.className = 'sms';
    el.innerHTML = `<i>${ICON.mail}</i><div><b>Messages · PRUUF <em>now</em></b><span>${esc(m.body.split('\n')[0])}</span><span class="pill" style="display:inline-block;margin-top:5px">dev inbox · tap to fill</span></div>`;
    el.onclick = () => { [...m.code].forEach((ch, i) => (ins[i].value = ch)); el.remove(); submit(); };
    $app.appendChild(el);
  } catch { /* no dev inbox: a real phone gets the real text */ }
}

// ---------------------------------------------------------------- routing after sign-in
async function route() {
  try {
    S.me = await api('GET', '/v1/me', { token: S.token });
    const st = S.me.status;
    S.userId = S.me.userId;
    if (st.state === 'VERIFIED' || st.state === 'UNDER_REVIEW' || st.state === 'SUSPENDED') return resultScreen(st);
    if (st.state === 'IN_PROGRESS') return resumeCheck();
    if (st.state === 'FAILED' && !st.canRetry) return resultScreen(st);
    // An assisted check runs on a shared branch device, so no passkey is made there.
    if (!S.me.assisted && (!S.me.devices.length || !S.me.deviceSignedIn)) return passkeyScreen();
    return docScreen(st.state === 'EXPIRED' || st.state === 'FAILED' ? st : null);
  } catch (e) {
    if (e.status === 401) { saveToken(null); return welcome(); }
    phoneScreen(e.message);
  }
}

// ---------------------------------------------------------------- passkey
const FINGERPRINT = '';
function passkeyScreen(error) {
  const has = S.me.devices.length > 0;
  const ok = passkeysSupported();
  screen({
    step: 'passkey',
    pipe: 3,
    back: async () => { try { await api('POST', '/v1/auth/logout', { token: S.token }); } catch {} saveToken(null); phoneScreen(); },
    title: has ? 'Confirm it’s you' : 'Secure this device',
    lead: has ? 'Use your fingerprint, face or screen lock to continue.' : 'Create a passkey so only this device can continue your verification. It uses your fingerprint, face or screen lock. Nothing is stored that could be reused elsewhere.',
    html: `${FINGERPRINT}${!ok ? errBox('This browser can’t create passkeys here. Open this page on https:// or http://localhost, in an up-to-date browser.') : ''}${error ? errBox(error) : ''}`,
    foot: `<button class="btn" id="pk" ${ok ? '' : 'disabled'}>${has ? 'Use passkey' : 'Create passkey'}</button>`,
    onMount: (r) => {
      const b = r.querySelector('#pk');
      b.onclick = () => busy(b, async () => {
        try {
          if (has) {
            const o = await api('POST', '/v1/devices/auth/options', { token: S.token });
            await api('POST', '/v1/devices/auth/verify', { token: S.token, json: { response: await usePasskey(o) } });
          } else {
            const o = await api('POST', '/v1/devices/register/options', { token: S.token });
            S.binding = (await api('POST', '/v1/devices/register/verify', { token: S.token, json: { response: await createPasskey(o) } })).bindingStrength;
          }
          S.me = await api('GET', '/v1/me', { token: S.token });
          docScreen();
        } catch (e) {
          if (e.name === 'NotAllowedError' || e.message === 'cancelled') return showErr('The passkey prompt was cancelled. Try again when you’re ready.');
          if (e.code === 'DEVICE_REVOKED') return showErr('This device was disabled for your safety. Please contact support.');
          if (e.code === 'DEVICE_ALREADY_REGISTERED') return showErr('This device is already set up. Use the passkey to continue.');
          showErr(e.message || 'Could not complete the passkey step.');
        }
      });
    },
  });
}

// ---------------------------------------------------------------- document choice
const DOCS = [
  { id: 'national_id', ico: ICON.id, tone: 't1', name: 'National ID card', sub: 'Front and back' },
  { id: 'permit', ico: ICON.car, tone: 't2', name: 'Driver’s permit', sub: 'Front and back' },
  { id: 'passport', ico: ICON.book, tone: 't3', name: 'Passport', sub: 'Photo page only' },
];
function docScreen(prev) {
  const msg = (prev?.appeal && prev.appeal.state !== 'open' ? appealPanel(prev.appeal) : '') + (prev?.message && !(prev.appeal?.state === 'overturned') ? errBox(prev.message) : '');
  const blocked = S.me?.blockedDocuments ?? [];
  const usable = DOCS.filter((d) => !blocked.includes(d.id));
  if (blocked.includes(S.docType) && usable.length) S.docType = usable[0].id;
  if (!usable.length) {
    return screen({
      step: 'id',
      pipe: 4,
      back: S.me?.assisted ? undefined : () => passkeyScreen(),
      title: 'We can’t verify you online',
      lead: 'Each of your documents was declined, so none can be used again here. Please contact support to finish verifying.',
      html: msg,
    });
  }
  screen({
    step: 'id',
    pipe: 4,
    back: S.me?.assisted ? undefined : () => passkeyScreen(),
    title: 'Choose your ID',
    lead: 'Use a valid, undamaged document. Good light, no glare.',
    html: `${msg}<div class="cards">${DOCS.map((d) => blocked.includes(d.id)
      ? `<button class="opt blocked" data-d="${d.id}" disabled aria-disabled="true"><span class="ico ${d.tone}">${d.ico}</span><div><b>${d.name}</b><small>Declined earlier · can’t be used again</small></div><i class="lockmark">${ICON.lock}</i></button>`
      : `<button class="opt" data-d="${d.id}" aria-pressed="${d.id === S.docType}"><span class="ico ${d.tone}">${d.ico}</span><div><b>${d.name}</b><small>${d.sub}</small></div><i class="radio"></i></button>`).join('')}</div>`,
    foot: `<button class="btn" id="st">Continue</button>`,
    onMount: (r) => {
      r.querySelectorAll('.opt:not(.blocked)').forEach((o) => (o.onclick = () => { S.docType = o.dataset.d; r.querySelectorAll('.opt:not(.blocked)').forEach((x) => x.setAttribute('aria-pressed', x === o)); }));
      const b = r.querySelector('#st');
      b.onclick = () => busy(b, async () => {
        try {
          const body = { documentType: S.docType };
          if (S.dev?.mockIdv) {
            // The mock reads back the same invented person the sample pictures show, so staff see matching data.
            const p = persona();
            const title = (t) => t.toLowerCase().replace(/(^|[\s-])\w/g, (m) => m.toUpperCase());
            const documentNumber = { national_id: p.idNumber, permit: p.permitNumber, passport: p.passportNumber }[S.docType];
            body.test = { scenario: S.scenario, profile: { firstName: title(p.given), lastName: title(p.surname), dateOfBirth: p.dob, documentNumber, expiryDate: S.docType === 'permit' ? p.permitExpiry : p.expiry } };
          }
          const s = await api('POST', '/v1/verification/start', { token: S.token, json: body });
          S.idv = s.idvSessionId; S.needsBack = s.needsBack; S.lastDoc = S.docType;
          if (s.resumed) return capture(s.nextStep === 'liveness' ? 'selfie' : s.nextStep, () => docScreen(), 'Picking up where you left off. Your earlier photos were saved.');
          capture('front');
        } catch (e) {
          if (e.code === 'VERIFICATION_ACTIVE') return resumeCheck();
          if (e.code === 'STEP_UP_REQUIRED' || e.code === 'DEVICE_REQUIRED') { S.me = await api('GET', '/v1/me', { token: S.token }); return passkeyScreen(); }
          if (e.code === 'DOCUMENT_BLOCKED') { S.me = await api('GET', '/v1/me', { token: S.token }); return docScreen({ message: e.message }); }
          if (e.code === 'IDV_ATTEMPT_LIMIT') return showErr('You’ve reached today’s limit of attempts. Please try again tomorrow.');
          showErr(e.message);
        }
      });
    },
  });
}

// ---------------------------------------------------------------- capture
const CAP = {
  front: { t: 'Front of your ID', l: 'Place it on a flat, dark surface. Fill the frame and keep all four corners visible.', cam: 'environment', guide: 'card', next: () => (S.docType === 'passport' ? 'selfie' : 'back') },
  back: { t: 'Back of your ID', l: 'Now flip it over. Same again: flat, bright, no glare.', cam: 'environment', guide: 'card', next: () => 'selfie' },
  selfie: { t: 'Take a selfie', l: 'Face the camera in good light. Remove glasses and hats. We check it’s really you, live.', cam: 'user', guide: 'face', next: () => null },
};
const GUIDE = {
  card: '<svg viewBox="0 0 220 140" class="guide" aria-hidden="true"><rect x="14" y="14" width="192" height="112" rx="12" class="g-dash"/><circle cx="62" cy="62" r="16" class="g-soft"/><path d="M38 104c4-14 14-20 24-20s20 6 24 20" class="g-soft"/><path d="M110 50h66M110 70h48M110 90h56" class="g-soft"/><path d="M14 38V26a12 12 0 0 1 12-12h12M182 14h12a12 12 0 0 1 12 12v12M206 102v12a12 12 0 0 1-12 12h-12M38 126H26a12 12 0 0 1-12-12v-12" class="g-corner"/></svg>',
  face: '<svg viewBox="0 0 220 220" class="guide" aria-hidden="true"><ellipse cx="110" cy="100" rx="58" ry="74" class="g-dash"/><path d="M20 214c6-40 40-56 90-56s84 16 90 56" class="g-soft"/><path d="M44 36V24a12 12 0 0 1 12-12h12M152 12h12a12 12 0 0 1 12 12v12M176 184v12a12 12 0 0 1-12 12h-12M68 208H56a12 12 0 0 1-12-12v-12" class="g-corner"/></svg>',
};
function capture(kind, back, note) {
  const c = CAP[kind];
  let photo = null, url = null;
  const slow = S.lowData ?? connectionIsSlow();
  screen({
    step: 'id',
    pipe: kind === 'selfie' ? 5 : 4,
    back: back ?? (() => docScreen()),
    title: c.t,
    lead: c.l,
    html: `${note ? `<div class="info" role="status">${esc(note)}</div>` : ''}<label class="cap ${c.guide}" id="cap"><input type="file" id="f" accept="image/*" capture="${c.cam}" class="sr-only" aria-label="${kind === 'selfie' ? 'Take a selfie' : 'Take a photo of your ID'}"><div id="ph">${GUIDE[c.guide]}<span class="snap">${ICON.camera}Tap to take a photo</span><div class="mut sm">or choose an image from your device</div></div></label>
      <div id="qa" aria-live="polite"></div>
      <label class="saver"><input type="checkbox" id="saver" ${slow ? 'checked' : ''}> <span>Weak signal or low data? Send smaller photos</span></label>
      ${S.dev ? '<div class="center" style="margin-top:12px"><button class="link" id="sample">Use a sample picture (dev)</button></div>' : ''}`,
    foot: `<div id="up" class="up" aria-live="polite" hidden></div><button class="btn" id="use" disabled>Use this photo</button><button class="btn ghost" id="retake" hidden>Retake</button>`,
    onMount: (r) => {
      const f = r.querySelector('#f'), cap = r.querySelector('#cap'), use = r.querySelector('#use'), re = r.querySelector('#retake'), qa = r.querySelector('#qa'), up = r.querySelector('#up'), saver = r.querySelector('#saver');
      saver.onchange = () => { S.lowData = saver.checked; if (photo?.source) preview(photo.source); };
      const preview = async (source) => {
        const p = await preparePhoto(source, kind, S.lowData ?? slow);
        photo = { ...p, source };
        if (url) URL.revokeObjectURL(url); url = URL.createObjectURL(p.blob);
        cap.classList.add('has'); cap.querySelector('#ph')?.remove(); cap.querySelector('img')?.remove();
        cap.insertAdjacentHTML('afterbegin', `<img alt="Your photo" src="${url}">`);
        use.disabled = false; re.hidden = false;
        const issues = await checkPhoto(p.blob, kind);
        qa.innerHTML = (issues.length ? `<div class="tip"><b>A retake may help</b><ul>${issues.map((i) => `<li>${esc(tipFor(i, kind))}</li>`).join('')}</ul><small>You can still use this photo.</small></div>` : '') +
          `<p class="mut sm sizeline">Ready to send · ${kb(p.bytes)}${p.original > p.bytes * 1.2 ? ` (made smaller from ${kb(p.original)})` : ''}</p>`;
        if (issues.length) { re.classList.remove('ghost'); use.classList.add('ghost'); } else { re.classList.add('ghost'); use.classList.remove('ghost'); }
      };
      f.onchange = () => f.files[0] && preview(f.files[0]);
      re.onclick = () => capture(kind, back);
      r.querySelector('#sample')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget; btn.disabled = true; btn.textContent = 'Drawing a sample…';
        await sleep(30);
        await preview(await samplePicture(kind, S.docType, persona()));
        btn.remove();
      });
      use.onclick = () => busy(use, async () => {
        const form = new FormData();
        form.set('file', photo.blob, `${kind}.jpg`);
        const path = kind === 'selfie' ? `/v1/verification/${S.idv}/liveness` : `/v1/verification/${S.idv}/document/${kind}`;
        up.hidden = false;
        const show = (t) => { up.textContent = t; };
        show(`Sending ${kb(photo.bytes)}…`);
        try {
          const res = await withRetry(
            () => upload(path, { token: S.token, form, onProgress: (x) => show(`Sending ${kb(photo.bytes)} · ${Math.round(x * 100)}%`) }),
            { onRetry: (n, max) => show(navigator.onLine === false ? `No signal. We’ll send it as soon as you’re back online (try ${n + 1} of ${max + 1}).` : `Connection dropped. Trying again (${n + 1} of ${max + 1})…`) },
          );
          if (kind === 'selfie') processing(res);
          else capture(c.next(), () => capture(kind, back));
        } catch (e) {
          up.hidden = true;
          if (e.code === 'IMAGE_TYPE') return showErr('Please use a JPEG, PNG or WebP photo.');
          if (e.code === 'IMAGE_SIZE') return showErr('That photo is too large. Try a smaller one.');
          if (e.code === 'NETWORK') return showErr('We couldn’t send the photo. Nothing is lost: press “Use this photo” again when you have signal.');
          if (e.code === 'WRONG_STEP') return resumeCheck();
          showErr(e.message);
        }
      });
    },
  });
}

/** Picks up an unfinished check after a reload or dropped connection, so it does not count as a new attempt. */
async function resumeCheck() {
  try {
    const { current } = await api('GET', '/v1/verification/current', { token: S.token });
    if (!current) return route();
    S.idv = current.idvSessionId; S.docType = current.documentType; S.needsBack = current.needsBack; S.lastDoc = current.documentType;
    if (current.nextStep === 'processing') return processing();
    const step = current.nextStep === 'liveness' ? 'selfie' : current.nextStep;
    capture(step, () => docScreen(), 'Picking up where you left off. Your earlier photos were saved.');
  } catch (e) { showErr(e.message); }
}

// ---------------------------------------------------------------- processing + polling
const PHRASES = ['Reading your document', 'Checking the security features', 'Matching your selfie to your ID', 'Making the decision'];
async function processing(first) {
  screen({
    step: 'id',
    pipe: 6,
    html: `<div class="center" role="status"><div class="spin" aria-hidden="true"></div><h2 tabindex="-1">Checking your details</h2><p class="mut sm">This usually takes under a minute.</p></div>
      <ul class="chk" id="chk">${PHRASES.map((p) => `<li><i></i><span>${p}</span></li>`).join('')}</ul>`,
  });
  const items = [...document.querySelectorAll('#chk li')];
  let i = 0;
  const paint = () => items.forEach((li, k) => { li.className = k < i ? 'done' : k === i ? 'act' : ''; });
  paint();
  timers.push(setInterval(() => { if (i < PHRASES.length - 1) { i++; paint(); } }, 2200));
  let status = first && first.pending === false ? first.status : null;
  if (!status) {
    if (S.dev?.mockIdv) api('POST', '/dev/idv/deliver').catch(() => {});
    for (let n = 0; n < 45 && !status; n++) {
      await sleep(n < 3 ? 1200 : 2500);
      try {
        const r = await api('GET', `/v1/verification/${S.idv}`, { token: S.token });
        if (r.status.state !== 'IN_PROGRESS') status = r.status;
      } catch (e) { if (e.status === 401) return welcome(); }
    }
  } else await sleep(1800); // a decided answer still deserves a beat, so the screen doesn't flash
  i = PHRASES.length; paint(); await sleep(500);
  S.idv = null;
  if (!status) status = await api('GET', '/v1/verification/status', { token: S.token });
  resultScreen(status);
}

// ---------------------------------------------------------------- results
const TICK = '<svg viewBox="0 0 52 52" class="tickdraw" aria-hidden="true"><circle cx="26" cy="26" r="23" class="tc"/><path d="m15 27 8 8 15-17" class="tp"/></svg>';
const CROSS = '<svg viewBox="0 0 52 52" class="tickdraw" aria-hidden="true"><circle cx="26" cy="26" r="23" class="tc"/><path d="m17 17 18 18M35 17 17 35" class="tp"/></svg>';
const CLOCK = '<svg viewBox="0 0 52 52" class="tickdraw" aria-hidden="true"><circle cx="26" cy="26" r="23" class="tc"/><path d="M26 14v13l8 5" class="tp"/></svg>';

function confetti() {
  return;
  const cv = document.createElement('canvas');
  cv.className = 'confetti';
  const box = $app.getBoundingClientRect();
  cv.width = box.width; cv.height = box.height;
  $app.appendChild(cv);
  const g = cv.getContext('2d');
  const cols = ['#c8102e', '#f0b429', '#2f5bd3', '#12805c', '#8b5cf6', '#ffffff'];
  const bits = Array.from({ length: 90 }, () => ({ x: cv.width / 2 + (Math.random() - 0.5) * 60, y: cv.height * 0.3, vx: (Math.random() - 0.5) * 9, vy: -Math.random() * 9 - 3, r: Math.random() * 6, w: 5 + Math.random() * 5, h: 3 + Math.random() * 4, c: cols[(Math.random() * cols.length) | 0], a: Math.random() * 6 }));
  let t = 0;
  const step = () => {
    g.clearRect(0, 0, cv.width, cv.height);
    for (const b of bits) { b.vy += 0.28; b.x += b.vx; b.y += b.vy; b.r += 0.18; g.save(); g.translate(b.x, b.y); g.rotate(b.r); g.globalAlpha = Math.max(0, 1 - t / 110); g.fillStyle = b.c; g.fillRect(-b.w / 2, -b.h / 2, b.w, b.h); g.restore(); }
    if (++t < 120 && cv.isConnected) requestAnimationFrame(step); else cv.remove();
  };
  requestAnimationFrame(step);
}

/** The record Phase 1 ends with, built only from what this app has been told. Illustrative: the real schema lives on the server. */
function recordFor(st) {
  const face = st.state === 'VERIFIED' ? 'pass' : st.state === 'UNDER_REVIEW' ? 'needs_review' : 'fail';
  return {
    pruuf_id: S.userId,
    state: st.state,
    assurance_level: st.assuranceLevel ?? null,
    verified_at: st.verifiedAt ?? null,
    expires_at: st.expiresAt ?? null,
    checks: { phone_otp: true, device_passkey: true, document_type: S.lastDoc ?? null, liveness_face_match: face },
    source_validated: false,
    credential_issued: false,
    policy_version: '1.0',
  };
}
// ---------------------------------------------------------------- appeal: ask a person to look again
const dueText = (d) => { try { return new Date(d).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' }); } catch { return ''; } };

function appealPanel(a) {
  const title = { open: 'A person is looking again', overturned: 'Checked: you can try again', upheld: 'Checked: the result stands' }[a.state];
  const due = a.state === 'open' ? `<small>${a.overdue ? 'This is taking longer than we planned. We are sorry.' : `You should hear back by ${esc(dueText(a.dueAt))}.`}</small>` : '';
  return `<div class="appeal ${a.state}"><b>${title}</b><p>${esc(a.message)}</p>${due}</div>`;
}

function appealScreen(st) {
  screen({
    step: 'result',
    back: () => resultScreen(st),
    title: 'Ask a person to check',
    lead: 'A trained person will look at your photos and what happened, then decide. It does not count against you.',
    html: `<div class="field"><label for="anote">Anything we should know? <span class="opt">Optional</span></label><textarea id="anote" rows="4" maxlength="500" placeholder="For example: my ID photo is old, I changed my name, or my camera is poor."></textarea></div>
      <p class="note">${ICON.lock}<span>Only trained staff see your photos, and every view is logged.</span></p>`,
    foot: `<button class="btn" id="sendappeal">Send for a check</button>`,
    onMount: (r) => {
      const b = r.querySelector('#sendappeal');
      b.onclick = () => busy(b, async () => {
        try {
          await api('POST', '/v1/verification/appeal', { token: S.token, json: { note: r.querySelector('#anote').value.trim() || undefined } });
          route();
        } catch (e) { if (e.code === 'APPEAL_EXISTS') return route(); showErr(e.message); }
      });
    },
  });
}

function resultScreen(st) {
  const L = { enhanced: 'Enhanced', standard: 'Standard', assisted: 'Assisted' };
  const V = {
    VERIFIED: { cls: 'good', ico: TICK, t: 'You’re verified', l: 'Your identity has been confirmed.' },
    UNDER_REVIEW: { cls: 'warn', ico: CLOCK, t: 'A person is checking', l: st.message || 'We need a closer look. This usually takes a short while. You don’t need to do anything.' },
    FAILED: { cls: 'bad', ico: CROSS, t: 'We couldn’t verify you', l: st.message || 'Something didn’t match. Please try again with a clearer photo.' },
    EXPIRED: { cls: 'bad', ico: CLOCK, t: 'Verification expired', l: 'Please verify again to continue.' },
    SUSPENDED: { cls: 'bad', ico: CROSS, t: 'Your account is on hold', l: 'Please contact support for help.' },
    PENDING: { cls: 'warn', ico: CLOCK, t: 'Almost there', l: 'Continue to verify your ID.' },
  }[st.state] ?? { cls: 'warn', ico: CLOCK, t: 'Status', l: st.state };
  const card = st.state === 'VERIFIED' ? `<div class="cred"><div class="cred-top"><span class="cred-logo">${LOGO}PRUUF Verify</span><span class="cred-lvl">${esc(L[st.assuranceLevel] ?? st.assuranceLevel)}</span></div>
      <div class="cred-lab">PRUUF ID</div><div class="cred-id mono">${esc(S.userId)}</div>
      <div class="cred-row"><div><span>Verified</span><b>${fmtDate(st.verifiedAt)}</b></div><div><span>Valid until</span><b>${fmtDate(st.expiresAt)}</b></div></div>
      <div class="cred-foot">${st.assuranceLevel === 'enhanced' ? 'Device-bound passkey' : st.assuranceLevel === 'assisted' ? 'Verified with staff help' : 'Synced passkey'}<i></i></div></div>` : '';
  side.step(6, st.state === 'VERIFIED' ? 'done' : st.state === 'UNDER_REVIEW' ? 'review' : st.state === 'PENDING' ? null : 'fail');
  side.record(['VERIFIED', 'UNDER_REVIEW', 'FAILED', 'SUSPENDED', 'EXPIRED'].includes(st.state) ? recordFor(st) : null);
  screen({
    step: 'result',
    html: `<div class="center"><div class="big ${V.cls}" aria-hidden="true">${V.ico}</div><h1 tabindex="-1">${V.t}</h1><p class="lead">${esc(V.l)}</p></div>${st.state === 'FAILED' && st.appeal ? appealPanel(st.appeal) : ''}${card}${st.state === 'VERIFIED' ? '<p class="note"><span>This confirms you through PRUUF Verify. It is not a full regulatory KYC check.</span></p>' : ''}`,
    foot: `${S.dev?.demo && st.state === 'VERIFIED' ? '<a class="btn" href="wallet/?add=1">Add to my PRUUF Wallet (Phase 2 demo)</a>' : ''}${partner() && ['VERIFIED', 'UNDER_REVIEW', 'FAILED'].includes(st.state) ? `<button class="btn" id="partner">Continue to ${esc(partner().name)} →</button>` : ''}${st.state === 'FAILED' && st.canAppeal ? '<button class="btn ghost" id="appeal">Ask a person to check</button>' : ''}${st.canRetry || st.state === 'EXPIRED' ? '<button class="btn" id="again">Try again</button>' : ''}${st.state === 'FAILED' && st.appeal?.state === 'open' ? '<button class="btn ghost" id="refresh">Check again</button>' : ''}${st.state === 'UNDER_REVIEW' ? '<button class="btn ghost" id="refresh">Check again</button>' : ''}${st.state === 'VERIFIED' ? '<button class="btn ghost" id="del">Delete my stored images</button>' : ''}${S.me?.assisted ? '<button class="btn" id="out">Finish and sign out</button>' : '<button class="btn ghost" id="out">Sign out</button>'}`,
    onMount: (r) => {
      if (st.state === 'VERIFIED') confetti();
      r.querySelector('#partner')?.addEventListener('click', () => { location.href = partner().back(S.userId); });
      r.querySelector('#again')?.addEventListener('click', route);
      r.querySelector('#appeal')?.addEventListener('click', () => appealScreen(st));
      r.querySelector('#refresh')?.addEventListener('click', route);
      r.querySelector('#del')?.addEventListener('click', async (e) => { try { const d = await api('POST', '/v1/me/evidence/delete', { token: S.token }); e.target.textContent = `Deleted (${d.deleted ?? 0})`; e.target.disabled = true; } catch (x) { showErr(x.message); } });
      r.querySelector('#out').onclick = async () => { try { await api('POST', '/v1/auth/logout', { token: S.token }); } catch {} saveToken(null); S.phone = ''; S.me = null; endAssist(); welcome(); };
    },
  });
}

// The invented person used for sample pictures. One per signed-in user, so retries show the same face.
function persona() {
  if (!S.persona) S.persona = makePersona(S.sampleSex);
  return S.persona;
}
// ---------------------------------------------------------------- dev tools (only when the server has DEV_ENDPOINTS)
async function devTools() {
  try { S.dev = await api('GET', '/dev/info'); } catch { return; }
  side.mount(document.querySelector('.shell'));
  api('GET', '/health').then((h) => side.setProvider(h.provider)).catch(() => {});
  const bar = document.getElementById('devbar');
  bar.hidden = false;
  bar.innerHTML = `<button id="dv">DEV</button>`;
  bar.querySelector('#dv').onclick = () => {
    const p = bar.querySelector('.panel');
    if (p) return p.remove();
    bar.insertAdjacentHTML('beforeend', `<div class="panel"><b>Development tools</b><span class="pill">not in production</span>
      <label class="sm">Sample person<select id="sx">${[['', 'Random'], ['F', 'Female'], ['M', 'Male']].map(([v, l]) => `<option value="${v}" ${v === (S.sampleSex || '') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="sm">Mock ID outcome<select id="sc">${S.dev.scenarios.map((s) => `<option ${s === S.scenario ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
      <div class="sm mut">Demo mode: everything runs in your browser. No SMS is sent and no photos leave this page.</div><div class="sm">Staff console: <a href="admin/">open it</a> (logins are on its sign-in page)</div><div class="sm">Demo phone: <a href="phone/">open it</a></div>${S.dev.demoStaff.map((u) => `<div class="sm mono">${esc(u.email)}</div>`).join('')}${S.dev.demoStaff[0] ? `<div class="sm mono">${esc(S.dev.demoStaff[0].password)}</div>` : ''}</div>`);
    bar.querySelector('#sc').onchange = (e) => (S.scenario = e.target.value);
    bar.querySelector('#sx').onchange = (e) => { S.sampleSex = e.target.value; S.persona = null; };
  };
}

await devTools();
const assistParam = new URLSearchParams(location.search).get('assist');
if (assistParam) {
  try { const r = await api('GET', `/v1/assist/${encodeURIComponent(assistParam)}`); S.assist = { code: assistParam, staffName: r.staffName }; }
  catch { S.assistError = 'This staff code has expired or was already used. Ask the staff member for a new one.'; }
}
try { S.retentionDays = (await api('GET', '/v1/notice')).evidenceRetentionDays; } catch { /* the notice falls back to 30 days */ }
S.token ? route() : welcome();
