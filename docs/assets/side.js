// The "behind the scenes" panel next to the citizen app, shown only in development and in the GitHub Pages demo:
// the verification pipeline, a live log of every call the app makes to the server, and the internal record
// that Phase 1 ends with. It only reads what the app already knows. It never changes the flow.
import { prettyMasked } from './format.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pad = (n) => String(n).padStart(2, '0');
const clock = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };

const PROVIDERS = { idswyft: 'Idswyft', mock: 'mock engine' };
let provider = 'the ID engine';
const STEPS = () => [
  ['Capture and consent', 'Mobile web, privacy notice'],
  ['Phone verification', 'SMS one-time code'],
  ['Secure device', 'Passkey challenge-response'],
  ['Document check', `OCR, expiry, consistency (${provider})`],
  ['Liveness and face match', `Selfie vs ID portrait (${provider})`],
  ['PRUUF Core decision', 'Policy, duplicates, audit'],
];
const MAX_LOG = 80;
let root = null, events = 0, active = 1, endState = null;

/** One short, human line for each call. Never prints tokens, full phone numbers or image data. */
function describe(method, path, res, err, opts) {
  if (err) return { text: `${err.status || 'ERR'} ${err.code || 'ERROR'}${err.status === 0 ? ' · cannot reach server' : ''}`, bad: true };
  const r = res ?? {};
  const route = `${method} ${path.split('?')[0].replace(/\/v1\/verification\/[a-f0-9-]{8,}(?=\/|$)/, '/v1/verification/:id').replace(/\/v1\/assist\/[^/]+$/, '/v1/assist/:code')}`;
  switch (route) {
    case 'GET /health': return { text: `${r.mode ?? 'sandbox'} ready · policy ${r.policy ?? '1.0'} · provider ${r.provider ?? 'mock'}` };
    case 'POST /v1/auth/otp/request': return { text: `code sent to ${prettyMasked(r.maskedPhone)} · expires in ${Math.round((r.expiresInSec ?? 300) / 60)} min` };
    case 'POST /v1/auth/otp/verify': return { text: `phone verified · ${r.created ? 'new user' : 'returning user'} · session started` };
    case 'GET /v1/me': return { text: `state ${r.status?.state} · ${r.devices?.length ?? 0} device${r.devices?.length === 1 ? '' : 's'} bound` };
    case 'POST /v1/auth/logout': return { text: 'session closed' };
    case 'POST /v1/devices/register/options': case 'POST /v1/devices/auth/options': return { text: 'passkey challenge issued' };
    case 'POST /v1/devices/register/verify': return { text: `device bound · ${r.bindingStrength ?? 'ok'}` };
    case 'POST /v1/devices/auth/verify': return { text: 'device confirmed' };
    case 'POST /v1/verification/start': return { text: `session opened · ${opts?.json?.documentType ?? 'document'} · ${r.needsBack ? 'front and back' : 'photo page'}` };
    case 'POST /v1/verification/:id/document/front': return { text: 'front image received · stored encrypted' };
    case 'POST /v1/verification/:id/document/back': return { text: 'back image received · stored encrypted' };
    case 'POST /v1/verification/:id/liveness': return { text: `selfie received · ${r.pending === false ? `decision ${r.status?.state}` : 'decision pending'}` };
    case 'GET /v1/verification/:id': case 'GET /v1/verification/status': return { text: `state ${(r.status ?? r).state}` };
    case 'GET /v1/verification/current': return { text: r.current ? `unfinished check found · continue at ${r.current.nextStep}` : 'nothing to resume' };
    case 'GET /v1/assist/:code': return { text: `assisted by ${r.staffName}` };
    case 'GET /v1/notice': return { text: `privacy notice ${r.version} · photos kept ${r.evidenceRetentionDays} days at most` };
    case 'POST /v1/verification/appeal': return { text: `appeal opened · a person will check by ${new Date(r.dueAt).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` };
    case 'POST /v1/me/evidence/delete': return { text: `images deleted (${r.deleted ?? 0})` };
    default: return { text: 'ok' };
  }
}

function paintSteps() {
  if (!root) return;
  root.querySelectorAll('.pl li').forEach((li, i) => {
    const n = i + 1;
    let cls = n < active ? 'done' : n === active ? 'act' : '';
    if (n === 6 && endState) cls = endState;           // done, fail or review
    if (endState === 'done') cls = 'done';
    if (endState && n < 6) cls = 'done';
    li.className = cls;
    li.querySelector('.num').innerHTML = cls === 'done' ? '✓' : cls === 'fail' ? '✕' : cls === 'review' ? '…' : pad(n);
  });
}

function colorJson(obj) {
  const line = (k, v, last) => {
    const val = typeof v === 'string' ? `<i class="s">"${esc(v)}"</i>` : typeof v === 'boolean' ? `<i class="b">${v}</i>` : v === null ? '<i class="n">null</i>' : `<i class="n">${esc(v)}</i>`;
    return `  <i class="k">"${esc(k)}"</i>: ${val}${last ? '' : ','}`;
  };
  const rows = (o, depth = 1) => Object.entries(o).map(([k, v], i, a) => {
    if (v && typeof v === 'object') return `  <i class="k">"${esc(k)}"</i>: {\n${Object.entries(v).map(([k2, v2], j, a2) => '  ' + line(k2, v2, j === a2.length - 1)).join('\n')}\n  }${i === a.length - 1 ? '' : ','}`;
    return line(k, v, i === a.length - 1);
  }).join('\n');
  return `{\n${rows(obj)}\n}`;
}

export const side = {
  /** Put the panel on the page next to the app. Call once. */
  mount(parent) {
    if (root) return;
    root = document.createElement('aside');
    root.className = 'side';
    root.setAttribute('aria-label', 'Behind the scenes');
    root.innerHTML = `<section class="sc"><header><h3>Verification pipeline</h3><span class="tagm">PHASE 1</span></header><ol class="pl"></ol></section>
      <section class="sc"><header><h3>Server activity</h3><span class="tagm" id="evn">0 EVENTS</span></header><div class="term" id="term" role="log" aria-live="off"></div></section>
      <section class="sc wide"><header><h3>Internal verified-user record</h3><span class="tagm">ILLUSTRATIVE SCHEMA</span></header>
        <div id="rec" class="rec empty">The internal record appears here when the journey finishes.</div>
        <p class="foot">Phase 1 ends here. No credential is issued and no government source is checked, so <code>source_validated</code> stays false.</p></section>`;
    parent.appendChild(root);
    root.querySelector('.pl').innerHTML = STEPS().map(([t, s]) => `<li><span class="num"></span><div><b>${t}</b><small>${esc(s)}</small></div></li>`).join('');
    paintSteps();
  },
  setProvider(name) {
    provider = PROVIDERS[name] ?? name ?? provider;
    if (!root) return;
    root.querySelectorAll('.pl li small').forEach((el, i) => { el.textContent = STEPS()[i][1]; });
  },
  /** Which of the six steps the person is on. Earlier ones show as done. */
  step(n, end = null) { active = n; endState = end; paintSteps(); },
  log(method, path, res, err, opts) {
    if (!root || path.startsWith('/dev/')) return;
    const term = root.querySelector('#term');
    const d = describe(method, path, res, err, opts);
    const shown = path.split('?')[0].replace(/\/v1\/verification\/[a-f0-9-]{8,}(?=\/|$)/, '/v1/verification/:id').replace(/\/v1\/assist\/[^/]+$/, '/v1/assist/:code');
    const row = document.createElement('div');
    row.className = 'ln';
    row.innerHTML = `<time>${clock()}</time><b class="m ${method.toLowerCase()}">${method}</b><div><span class="p">${esc(shown)}</span><span class="d ${d.bad ? 'bad' : ''}">${esc(d.text)}</span></div>`;
    term.appendChild(row);
    while (term.children.length > MAX_LOG) term.firstChild.remove();
    term.scrollTop = term.scrollHeight;
    events++;
    root.querySelector('#evn').textContent = `${events} EVENT${events === 1 ? '' : 'S'}`;
  },
  /** Show the record the journey ends with. */
  record(obj) {
    if (!root) return;
    const el = root.querySelector('#rec');
    el.classList.toggle('empty', !obj);
    el.innerHTML = obj ? `<pre>${colorJson(obj)}</pre>` : 'The internal record appears here when the journey finishes.';
  },
  /** Back to the start (Start over). The activity log stays, so you can see the restart. */
  reset() { active = 1; endState = null; paintSteps(); this.record(null); },
};
