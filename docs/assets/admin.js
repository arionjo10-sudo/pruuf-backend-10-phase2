import { api } from './admin-api.js';
import { formatAsTyped, prettyLast4 } from './format.js';

const $ = document.getElementById('root');
const S = { token: sessionStorage.getItem('pruuf.admin') || null, admin: JSON.parse(sessionStorage.getItem('pruuf.adminInfo') || 'null'), tab: 'overview', blobs: [], timer: null, live: true, filter: { sev: '', reason: '', q: '' } };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pad = (n) => String(n).padStart(2, '0');
const stamp = (s) => { if (!s) return '—'; const d = new Date(s); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const hms = (s) => { if (!s) return '—'; const d = new Date(s); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const ago = (s) => {
  if (!s) return '—';
  const m = Math.max(0, Math.round((Date.now() - new Date(s).getTime()) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
};
const until = (s) => { const ms = new Date(s) - Date.now(); if (ms <= 0) return 'purge due'; const h = Math.round(ms / 3600000); return h < 48 ? `purges in ${Math.max(1, h)}h` : `purges in ${Math.round(h / 24)}d`; };
const secs = (a, b) => (a && b ? `${Math.max(0, Math.round((new Date(b) - new Date(a)) / 1000))}s` : '');
const DOC = { national_id: 'National ID', permit: 'Driver’s permit', passport: 'Passport' };
const SEVC = { critical: '#ff4d5e', high: '#ff8a3d', medium: '#f5c542', low: '#5fb3ff' };
const ACTOR = { user: '#5fb3ff', admin: '#f5c542', system: '#8fa1b3', provider: '#a78bfa' };

const TABS = { overview: ['reviewer', 'admin', 'auditor'], failures: ['reviewer', 'admin'], alerts: ['admin', 'auditor'], queue: ['reviewer', 'admin'], appeals: ['reviewer', 'admin'], assist: ['reviewer', 'admin'], users: ['admin'], audit: ['admin', 'auditor'], staff: ['admin'], account: ['reviewer', 'admin', 'auditor'] };
const LABEL = { overview: 'Dashboard', failures: 'Failed verifications', alerts: 'Security alerts', queue: 'Review queue', appeals: 'Appeals', assist: 'Assisted checks', users: 'User lookup', audit: 'Event log', staff: 'Staff accounts', account: 'My account' };
const GROUP = { overview: 'MONITOR', failures: 'MONITOR', alerts: 'MONITOR', queue: 'RESPOND', appeals: 'RESPOND', assist: 'RESPOND', users: 'RESPOND', audit: 'INVESTIGATE', staff: 'ACCOUNT', account: 'ACCOUNT' };
const idem = () => crypto.randomUUID();

const svg = (inner) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
const I = {
  overview: svg('<rect x="3" y="3" width="7.5" height="9" rx="1"/><rect x="13.5" y="3" width="7.5" height="5" rx="1"/><rect x="13.5" y="11" width="7.5" height="10" rx="1"/><rect x="3" y="15" width="7.5" height="6" rx="1"/>'),
  alerts: svg('<path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9z"/><path d="M10 20a2 2 0 0 0 4 0"/>'),
  failures: svg('<path d="M12 3 2.5 20h19z"/><path d="M12 10v4.5M12 17.2v.1"/>'),
  queue: svg('<path d="M4 13l2.2-7a2 2 0 0 1 1.9-1.4h7.8a2 2 0 0 1 1.9 1.4L20 13"/><path d="M4 13v5a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 18v-5h-4.5a3.5 3.5 0 0 1-7 0z"/>'),
  appeals: svg('<path d="M12 3v3M5.6 5.6l2 2M3 12h3M18.4 5.6l-2 2M21 12h-3"/><path d="M8.5 18.5h7M9.5 21h5M9 15.5a4.5 4.5 0 1 1 6 0c-.6.6-1 1.2-1 2h-4c0-.8-.4-1.4-1-2z"/>'),
  assist: svg('<circle cx="9" cy="7.5" r="3"/><path d="M3.5 19c.6-3.3 2.8-5 5.5-5s4.9 1.7 5.5 5"/><path d="M15.5 11.5l2 2 3.5-4"/>'),
  users: svg('<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>'),
  audit: svg('<path d="M4 6h16M4 10h16M4 14h10M4 18h7"/>'),
  out: svg('<path d="M14 4.5h4.5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H14M10 8l-4 4 4 4M6 12h10"/>'),
  refresh: svg('<path d="M20 12a8 8 0 1 1-2.5-5.8"/><path d="M20 4v4h-4"/>'),
  lock: svg('<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>'),
  shield: svg('<path d="M12 2.8 4 6v6c0 4.8 3.3 8.3 8 10 4.7-1.7 8-5.2 8-10V6z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>'),
};
I.account = I.lock; I.staff = I.assist;
const hue = (s) => [...String(s)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % 360;
const avatar = (id, label) => `<span class="av" style="--c:hsl(${hue(id)} 45% 30%)">${esc((label || String(id).replace(/^PRF-/, '')).slice(0, 2).toUpperCase())}</span>`;
const sevPill = (s) => `<span class="sev ${esc(s)}">${esc(s)}</span>`;
const codes = (list, cls = 't') => (list || []).map((x) => `<span class="tag ${cls}">${esc(x)}</span>`).join('');
const score = (v, good = 0.8, warn = 0.6) => (v === null || v === undefined ? '<span class="sc na">n/a</span>' : `<span class="sc ${v >= good ? 'good' : v >= warn ? 'warn' : 'bad'}">${v.toFixed(2)}</span>`);
const riskColor = (r) => (r >= 70 ? SEVC.critical : r >= 45 ? SEVC.high : r >= 25 ? SEVC.medium : SEVC.low);
const meter = (r) => `<div class="meter" title="PRUUF risk score"><div class="bar"><i style="width:${r}%;--c:${riskColor(r)}"></i></div><b>${r}</b></div>`;

const call = async (m, p, o = {}) => {
  try { return await api(m, `/admin/v1${p}`, { token: S.token, ...o }); }
  catch (e) {
    if (e.status === 401) signOut(e.message && /inactiv/.test(e.message) ? e.message : 'You were signed out. Sign in again.', false);
    else if (e.status === 403 && e.code === 'MFA_SETUP_REQUIRED') setupScreen();
    throw e;
  }
};
/** Signing out also ends the session on the server, so a copied token stops working at once. */
function signOut(note, tellServer = true) {
  clearInterval(S.timer);
  const t = S.token;
  if (t && tellServer) api('POST', '/admin/v1/logout', { token: t, json: {} }).catch(() => {});
  S.token = null; S.admin = null; sessionStorage.removeItem('pruuf.admin'); sessionStorage.removeItem('pruuf.adminInfo'); login(typeof note === 'string' ? note : '');
}
const IDLE_MS = 30 * 60_000;
['pointerdown', 'keydown', 'touchstart'].forEach((ev) => addEventListener(ev, () => { S.last = Date.now(); }, { passive: true }));
S.last = Date.now();
function finishLogin(r) {
  S.token = r.token; S.admin = r.admin; S.last = Date.now();
  sessionStorage.setItem('pruuf.admin', r.token); sessionStorage.setItem('pruuf.adminInfo', JSON.stringify(r.admin));
  S.tab = 'overview';
  if (r.mfaSetupRequired) setupScreen(); else shell();
}
const msg = (el, text, ok = false) => { el.innerHTML = text ? `<div class="${ok ? 'note' : 'err'}" role="alert">${esc(text)}</div>` : ''; };
const BRAND = `<div class="brand"><span class="mk">${I.shield}</span>PRUUF<small>SOC // identity ops</small></div>`;

/* ---------------- sign in ---------------- */
async function login(note = '') {
  let hints = '';
  try {
    const d = await api('GET', '/dev/info');
    hints = d.demoStaff.length ? `<div class="demoacc"><span>Demo accounts for this demo. Click one to fill the form.</span>${d.demoStaff.map((u) => `<button type="button" data-e="${esc(u.email)}" data-p="${esc(u.password)}">${avatar(u.email, u.role)}<span><b>${esc(u.email)}</b><small>${esc(u.role)}</small></span></button>`).join('')}</div>` : '';
  } catch {}
  $.innerHTML = `<main class="login"><div class="box">${BRAND}<h1>Staff console</h1><p class="mut" style="margin:0 0 16px">Sign in with your PRUUF staff account.</p>
    <form class="frm" id="f"><input id="em" type="email" aria-label="Email" placeholder="Email" autocomplete="username" required><input id="pw" type="password" aria-label="Password" placeholder="Password" autocomplete="current-password" required><button class="btn">Sign in</button><div id="m">${note ? `<div class="note w" role="alert">${esc(note)}</div>` : ''}</div><button type="button" class="ghostbtn" id="rs">Have a reset code from an administrator?</button></form>${hints}
    <div class="warn">Authorised staff only. Every view and action on this console is written to a tamper-evident log.</div></div></main>`;
  $.querySelectorAll('[data-e]').forEach((b) => (b.onclick = () => { $.querySelector('#em').value = b.dataset.e; $.querySelector('#pw').value = b.dataset.p; }));
  $.querySelector('#f').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const r = await api('POST', '/admin/v1/login', { json: { email: $.querySelector('#em').value, password: $.querySelector('#pw').value } });
      if (r.mfaRequired) mfaStep(r.challenge, r.demoHint); else finishLogin(r);
    } catch (x) { msg($.querySelector('#m'), x.code === 'ACCOUNT_LOCKED' || x.code === 'RATE_LIMITED' ? `Too many attempts. Try again in ${Math.ceil((x.retryAfter || 900) / 60)} minutes.` : 'Those details are not right.'); }
  };
  $.querySelector('#rs').onclick = () => resetScreen();
}

const authBox = (inner) => { $.innerHTML = `<main class="login"><div class="box">${BRAND}${inner}</div></main>`; };

function mfaStep(challenge, hint = '') {
  authBox(`<h1>Enter your code</h1><p class="mut" style="margin:0 0 16px">Open your authenticator app and type the 6-digit code for PRUUF Verify.</p>
    <form class="frm" id="f"><input id="cd" aria-label="6-digit code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required><button class="btn">Verify</button><button type="button" class="ghostbtn" id="bk">Back</button><div id="m">${hint ? `<div class="note w">${esc(hint)}</div>` : ''}</div></form>`);
  $.querySelector('#cd').focus();
  $.querySelector('#bk').onclick = () => login();
  $.querySelector('#f').onsubmit = async (e) => {
    e.preventDefault();
    try { finishLogin(await api('POST', '/admin/v1/login/mfa', { json: { challenge, code: $.querySelector('#cd').value.trim() } })); }
    catch (x) { if (/start again|expired/i.test(x.message || '')) return login('That sign-in step ended. Start again.'); msg($.querySelector('#m'), x.code === 'RATE_LIMITED' ? 'Too many attempts. Try again later.' : 'That code is not right. Wait for the next one and try again.'); }
  };
}

/** A person with an administrator's one-time code sets a new password here. There is no emailed link to intercept. */
function resetScreen() {
  authBox(`<h1>Reset your password</h1><p class="mut" style="margin:0 0 16px">An administrator gives you a one-time code. It works once and lasts 30 minutes.</p>
    <form class="frm" id="f"><input id="em" type="email" aria-label="Email" placeholder="Email" autocomplete="username" required><input id="cd" aria-label="Reset code" placeholder="Reset code (XXXX-XXXX-XXXX)" autocomplete="off" required>
    <input id="n1" type="password" aria-label="New password" placeholder="New password (12+ characters)" autocomplete="new-password" required><input id="n2" type="password" aria-label="Repeat new password" placeholder="Repeat new password" autocomplete="new-password" required>
    <button class="btn">Set new password</button><button type="button" class="ghostbtn" id="bk">Back to sign in</button><div id="m"></div></form>`);
  $.querySelector('#bk').onclick = () => login();
  $.querySelector('#f').onsubmit = async (e) => {
    e.preventDefault();
    if ($.querySelector('#n1').value !== $.querySelector('#n2').value) return msg($.querySelector('#m'), 'The two passwords are different.');
    try {
      await api('POST', '/admin/v1/reset', { json: { email: $.querySelector('#em').value, code: $.querySelector('#cd').value, newPassword: $.querySelector('#n1').value } });
      login('Password changed. Sign in with the new one.');
    } catch (x) { msg($.querySelector('#m'), x.code === 'WEAK_PASSWORD' ? x.message : x.code === 'RATE_LIMITED' ? 'Too many attempts. Try again later.' : 'That reset code is not valid, or it has expired.'); }
  };
}

/** Shown after sign-in when this deployment requires an authenticator app and the person has none yet. */
function setupScreen() {
  clearInterval(S.timer);
  authBox('<h1>Set up your authenticator</h1><p class="mut" style="margin:0 0 12px">This console shows ID photos, so a password alone is not enough. Set up an authenticator app once.</p><div id="mb"></div>');
  mfaSetup($.querySelector('#mb'), () => shell());
}
async function mfaSetup(el, done) {
  el.innerHTML = '<div class="loading">preparing…</div>';
  try {
    const s = await call('POST', '/mfa/start', { json: {} });
    el.innerHTML = `<ol class="steps"><li>In an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password), choose <b>Enter a setup key</b>.</li><li>Type this key. It is time-based.</li></ol>
      <div class="codebig"><b class="mono" id="sk">${esc(s.secret.match(/.{1,4}/g).join(' '))}</b></div>
      <p class="sm mut"><a href="${esc(s.otpauthUri)}">Open in an authenticator app on this device</a></p>${s.demoHint ? `<div class="note w">${esc(s.demoHint)}</div>` : ''}
      <form class="frm" id="mf"><input id="mc" aria-label="6-digit code from the app" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" placeholder="6-digit code" required><button class="btn">Turn on</button><div id="mm"></div></form>`;
    el.querySelector('#mf').onsubmit = async (e) => {
      e.preventDefault();
      try { await call('POST', '/mfa/confirm', { json: { code: el.querySelector('#mc').value.trim() } }); S.admin = { ...S.admin }; done(); }
      catch (x) { msg(el.querySelector('#mm'), x.code === 'RATE_LIMITED' ? 'Too many attempts. Try again later.' : 'That code is not right. Wait for the next one and try again.'); }
    };
  } catch (x) { el.innerHTML = `<div class="err">${esc(x.message)}</div>`; }
}

/* ---------------- frame ---------------- */
function shell() {
  clearInterval(S.timer);
  const tabs = Object.keys(TABS).filter((t) => TABS[t].includes(S.admin.role));
  if (!tabs.includes(S.tab)) S.tab = tabs[0];
  let lastGroup = '';
  const nav = tabs.map((t) => {
    const g = GROUP[t] !== lastGroup ? `<div class="grp">${GROUP[t]}</div>` : '';
    lastGroup = GROUP[t];
    const badge = t === 'queue' ? '<span class="count w" id="qc" hidden></span>' : t === 'failures' ? '<span class="count" id="fc" hidden></span>' : t === 'appeals' ? '<span class="count w" id="ac" hidden></span>' : t === 'alerts' ? '<span class="count" id="sa" hidden></span>' : '';
    return `${g}<button data-t="${t}" ${t === S.tab ? 'aria-current="page"' : ''}>${I[t]}${LABEL[t]}${badge}</button>`;
  }).join('');
  $.innerHTML = `<div class="soc"><header class="topbar">${BRAND}<span class="envtag">DEMO</span><div class="sp"></div>
      <span class="live ${S.live ? '' : 'off'}" id="live" title="Auto-refresh every 15 seconds. Click to pause."><i></i><span id="clk"></span></span>
      <div class="whochip">${avatar(S.admin.email || S.admin.name, S.admin.name)}<b>${esc(S.admin.name)}</b><span class="role">${esc(S.admin.role)}</span><button class="iconbtn" id="so" title="Sign out" aria-label="Sign out">${I.out}</button></div></header>
    <nav class="side" aria-label="Console sections">${nav}<div class="foot">policy pruuf-policy-1.0<br>retention: evidence auto-purged</div></nav>
    <div class="main"><main class="wrap" id="v"></main></div></div>`;
  $.querySelectorAll('[data-t]').forEach((b) => (b.onclick = () => { S.tab = b.dataset.t; shell(); }));
  $.querySelector('#so').onclick = () => signOut();
  const live = $.querySelector('#live');
  live.onclick = () => { S.live = !S.live; live.classList.toggle('off', !S.live); };
  const clk = $.querySelector('#clk');
  const tick = () => {
    const d = new Date(); clk.textContent = `${stamp(d)} ${S.live ? 'LIVE' : 'PAUSED'}`;
    if (Date.now() - S.last > IDLE_MS) signOut('You were signed out after 30 minutes without activity.');
  };
  tick();
  let n = 0;
  S.timer = setInterval(() => {
    tick();
    if (S.live && ++n % 15 === 0 && S.tab === 'overview' && document.querySelector('#dash')) overview($.querySelector('#v'), true);
  }, 1000);
  const v = $.querySelector('#v');
  if (S.tab === 'failures' && S.pendingFailure) { const id = S.pendingFailure; S.pendingFailure = null; failureView(v, id); }
  else ({ overview, failures, queue, appeals: appealsView, alerts: alertsView, assist: assistView, users, audit, staff: staffView, account: accountView })[S.tab](v);
  badges(tabs);
}
function badges(tabs) {
  if (tabs.includes('queue')) call('GET', '/funnel').then((f) => { const c = $.querySelector('#qc'); if (c && f.openReviews) { c.hidden = false; c.textContent = f.openReviews; } }).catch(() => {});
  if (tabs.includes('alerts')) call('GET', '/funnel').then((f) => { const c = $.querySelector('#sa'); if (c && f.alerts?.open) { c.hidden = false; c.textContent = f.alerts.open; } }).catch(() => {});
  if (tabs.includes('appeals')) call('GET', '/funnel').then((f) => { const c = $.querySelector('#ac'); if (c && f.appeals?.open) { c.hidden = false; c.textContent = f.appeals.open; } }).catch(() => {});
  if (tabs.includes('failures')) call('GET', '/failures?limit=500').then((f) => { const c = $.querySelector('#fc'); if (c && f.summary.last24h) { c.hidden = false; c.textContent = f.summary.last24h; } }).catch(() => {});
}
const head = (title, sub, right = '') => `<div class="pghead"><div><h1>${title}</h1>${sub ? `<p>${sub}</p>` : ''}</div><div class="sp">${right}</div></div>`;
const refreshBtn = '<button class="ghostbtn" id="rf">' + I.refresh + 'Refresh</button>';

/* ---------------- dashboard ---------------- */
async function overview(v, quiet = false) {
  if (!quiet) v.innerHTML = head('Dashboard', 'Live view of verification outcomes and failed attempts.') + '<div class="loading">loading telemetry…</div>';
  try {
    const canFail = TABS.failures.includes(S.admin.role), canLog = TABS.audit.includes(S.admin.role);
    const [f, fl, log] = await Promise.all([
      call('GET', '/funnel'),
      canFail ? call('GET', '/failures?limit=500') : null,
      canLog ? call('GET', '/audit?limit=40') : null,
    ]);
    const b = f.byStatus;
    const decided = b.VERIFIED + b.FAILED;
    const pass = decided ? Math.round((b.VERIFIED / decided) * 100) : null;
    const k = (label, val, c, sub = '') => `<div class="kpi" style="--c:${c}"><span>${label}</span><b>${val}</b><small>${sub}</small></div>`;
    const sum = fl?.summary;
    const ap = f.appeals;
    const apKpis = ap ? `<div class="kpis">${k('Open appeals', ap.open, SEVC.medium, ap.overdue ? `${ap.overdue} past the target time` : 'none overdue')}${k('Appeals overturned', ap.overturnRate === null ? '—' : `${Math.round(ap.overturnRate * 100)}%`, '#2fd08a', `${ap.overturned} overturned · ${ap.upheld} upheld`)}</div>` : '';
    const al = f.alerts ? `<div class="kpis">${k('Open security alerts', f.alerts.open, f.alerts.high ? SEVC.critical : SEVC.low, f.alerts.high ? `${f.alerts.high} high severity` : 'none high severity')}</div>` : '';
    let html = `<div id="dash">` + head('Dashboard', 'Live view of verification outcomes and failed attempts.', refreshBtn) +
      `<div class="kpis">${k('Verified', b.VERIFIED, '#2fd08a', pass === null ? 'no decisions yet' : `${pass}% pass rate`)}${k('Failed (current)', b.FAILED, SEVC.critical, sum ? `${sum.total} failed attempts all time` : '')}${k('Under review', b.UNDER_REVIEW, SEVC.medium, `${f.openReviews} open case${f.openReviews === 1 ? '' : 's'}`)}${k('In progress', b.PENDING + b.IN_PROGRESS, '#5fb3ff', 'pending + in progress')}${sum ? k('Failures 24h', sum.last24h, SEVC.high, `${sum.repeatUsers} repeat user${sum.repeatUsers === 1 ? '' : 's'}`) + k('Blocked documents', sum.activeBlocks, '#a78bfa', 'cannot be reused') : ''}${k('Suspended', b.SUSPENDED, '#a78bfa', `${b.EXPIRED} expired`)}</div>`;
    html += apKpis + al;
    if (sum) {
      const sevTotal = Object.values(sum.bySeverity).reduce((a, x) => a + x, 0) || 1;
      const reasons = Object.entries(sum.byReason).sort((a, c) => c[1] - a[1]).slice(0, 8);
      const rmax = Math.max(1, ...reasons.map((r) => r[1]));
      html += `<div class="grid g32">
        <section class="panel"><header><h2 class="ph">Recent failed verifications</h2><span class="sp"><button class="ghostbtn" id="all">View all →</button></span></header>
          ${fl.items.length ? `<div class="tw"><table><thead><tr><th>Severity</th><th>Time</th><th>User</th><th>Reason</th><th>Risk</th></tr></thead><tbody>${fl.items.slice(0, 8).map((i) => `<tr class="row frow" data-id="${i.id}"><td>${sevPill(i.severity)}</td><td class="mono mut">${hms(i.decidedAt)}</td><td class="mono">${esc(i.userId)}</td><td>${codes(i.reasonCodes)}${i.appeal ? ` <span class="tag ${i.appeal === 'overturned' ? 'g' : i.appeal === 'open' ? 'w' : 'b'}">appeal ${esc(i.appeal)}</span>` : ''}</td><td>${meter(i.risk)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty"><b>No failed verifications</b>Failures will stream in here.</div>'}
        </section>
        <div class="grid" style="align-content:start">
          <section class="panel"><header><h2 class="ph">Severity distribution</h2></header><div class="pb">
            <div class="sevstack">${['critical', 'high', 'medium', 'low'].map((s) => `<i style="width:${(sum.bySeverity[s] / sevTotal) * 100}%;background:${SEVC[s]}"></i>`).join('')}</div>
            <div class="legend">${['critical', 'high', 'medium', 'low'].map((s) => `<span style="--c:${SEVC[s]}">${s} ${sum.bySeverity[s]}</span>`).join('')}</div></div></section>
          <section class="panel"><header><h2 class="ph">Top failure reasons</h2></header><div class="pb">${reasons.length ? `<div class="hbars">${reasons.map(([r, n]) => `<div class="hbar"><span class="t" title="${esc(r)}">${esc(r)}</span><div class="bar"><i style="width:${(n / rmax) * 100}%;--c:${SEVC.high}"></i></div><b>${n}</b></div>`).join('')}</div>` : '<span class="mut">No data yet.</span>'}</div></section>
        </div></div>`;
    }
    if (log) {
      html += `<section class="panel" style="margin-top:12px"><header><h2 class="ph">Event stream</h2><span class="mut sm">latest 40 · tamper-evident log</span></header><div class="stream" tabindex="0" role="log" aria-label="Event stream">${log.entries.map((e) => `<div><span class="ts">${hms(e.ts)}</span><span class="ac" style="color:${ACTOR[e.actor_type] || '#8fa1b3'}">${esc(e.actor_type)}</span><span class="ev">${esc(e.action)} <em>${esc(e.subject_type || '')} ${esc(e.subject_id || '')}</em></span></div>`).join('')}</div></section>`;
    }
    html += '</div>';
    v.innerHTML = html;
    v.querySelector('#rf').onclick = () => overview(v);
    v.querySelector('#all')?.addEventListener('click', () => { S.tab = 'failures'; shell(); });
    v.querySelectorAll('.frow').forEach((r) => (r.onclick = () => { S.tab = 'failures'; S.pendingFailure = r.dataset.id; shell(); }));
  } catch (e) { if (!quiet) v.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

/* ---------------- failed verifications ---------------- */
async function failures(v) {
  v.innerHTML = head('Failed verifications', 'Every attempt the engine or a reviewer declined, newest first.') + '<div class="loading">querying…</div>';
  try {
    const r = await call('GET', '/failures?limit=500');
    const reasons = Object.keys(r.summary.byReason).sort();
    const draw = () => {
      const f = S.filter, q = f.q.trim().toUpperCase();
      const rows = r.items.filter((i) => (!f.sev || i.severity === f.sev) && (!f.reason || i.reasonCodes.includes(f.reason)) && (!q || i.userId.includes(q) || String(i.phoneLast4).includes(q)));
      v.querySelector('#cnt').textContent = `${rows.length} of ${r.items.length}`;
      v.querySelector('#tb').innerHTML = rows.length
        ? rows.map((i) => `<tr class="row" data-id="${i.id}"><td>${sevPill(i.severity)}</td><td class="mono mut" title="${esc(i.decidedAt)}">${stamp(i.decidedAt)}</td><td><div class="usr">${avatar(i.userId)}<div><span class="mono">${esc(i.userId)}</span><div class="sm mut mono">${esc(prettyLast4(i.phoneLast4))}</div></div></div></td><td>${esc(DOC[i.documentType] || i.documentType || '—')}${i.assistedBy ? ` <span class="tag b" title="Helped by ${esc(i.assistedBy)}">assisted</span>` : ''}${i.documentBlocked ? ` <span class="tag" title="This document can’t be used again">${I.lock.replace('<svg', '<svg width="11" height="11"')}blocked</span>` : ''}</td><td>${codes(i.reasonCodes)}</td><td>${score(i.scores.face)}</td><td>${score(i.scores.liveness)}</td><td>${score(i.scores.document, 0.9, 0.7)}</td><td>${meter(i.risk)}</td><td class="mono">${i.userFailures > 1 ? `<span class="tag w">${i.userFailures}×</span>` : '1'}</td><td><span class="tag ${i.decisionBasis === 'manual_review' ? 'w' : 'b'}">${i.decisionBasis === 'manual_review' ? 'reviewer' : 'engine'}</span></td></tr>`).join('')
        : '<tr><td colspan="11"><div class="empty"><b>No matches</b>Change the filters to see more.</div></td></tr>';
      v.querySelectorAll('tr.row').forEach((tr) => (tr.onclick = () => failureView(v, tr.dataset.id)));
    };
    v.innerHTML = head('Failed verifications', 'Every attempt the engine or a reviewer declined, newest first. Opening one is recorded in the event log.', refreshBtn) +
      `<div class="kpis">${[['Total', r.summary.total, SEVC.low], ['Last 24h', r.summary.last24h, SEVC.high], ['Critical', r.summary.bySeverity.critical, SEVC.critical], ['High', r.summary.bySeverity.high, SEVC.high], ['Repeat users', r.summary.repeatUsers, SEVC.medium], ['Blocked docs', r.summary.activeBlocks, '#a78bfa']].map(([l, n, c]) => `<div class="kpi" style="--c:${c}"><span>${l}</span><b>${n}</b></div>`).join('')}</div>
      <section class="panel"><div class="filters"><input id="q" aria-label="Search failed verifications" placeholder="Search user ID or last 4 digits" value="${esc(S.filter.q)}">
        <select id="fs" aria-label="Severity"><option value="">All severities</option>${['critical', 'high', 'medium', 'low'].map((s) => `<option ${S.filter.sev === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
        <select id="fr" aria-label="Reason"><option value="">All reasons</option>${reasons.map((x) => `<option ${S.filter.reason === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
        <span class="mut mono sm" id="cnt" style="margin-left:auto"></span></div>
        <div class="tw" style="max-height:none"><table><thead><tr><th>Severity</th><th>Decided</th><th>User</th><th>Document</th><th>Reasons</th><th>Face</th><th>Liveness</th><th>Doc</th><th>Risk</th><th>Fails</th><th>By</th></tr></thead><tbody id="tb"></tbody></table></div></section>`;
    v.querySelector('#rf').onclick = () => failures(v);
    v.querySelector('#q').oninput = (e) => { S.filter.q = e.target.value; draw(); };
    v.querySelector('#fs').onchange = (e) => { S.filter.sev = e.target.value; draw(); };
    v.querySelector('#fr').onchange = (e) => { S.filter.reason = e.target.value; draw(); };
    draw();
  } catch (e) { v.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

function lightbox(src, alt) {
  const el = document.createElement('div');
  el.className = 'lightbox';
  el.innerHTML = `<img src="${src}" alt="${esc(alt)}">`;
  el.onclick = () => el.remove();
  document.addEventListener('keydown', function k(e) { if (e.key === 'Escape') { el.remove(); document.removeEventListener('keydown', k); } });
  document.body.appendChild(el);
}
async function loadEvidence(box, list) {
  S.blobs.forEach(URL.revokeObjectURL); S.blobs = [];
  const live = list.filter((x) => !x.deleted_at);
  if (!live.length) { box.innerHTML = `<span class="mut">${list.length ? 'Images were deleted under the retention policy.' : 'No stored images.'}</span>`; return; }
  for (const e of live) {
    try {
      const res = await call('GET', `/evidence/${e.id}`, { raw: true });
      const url = URL.createObjectURL(await res.blob()); S.blobs.push(url);
      box.insertAdjacentHTML('beforeend', `<figure><img src="${url}" alt="${esc(e.kind)}"><figcaption>${esc(e.kind.replace('_', ' '))}${e.delete_after ? ` · ${until(e.delete_after)}` : ''}</figcaption></figure>`);
      box.lastElementChild.querySelector('img').onclick = () => lightbox(url, e.kind);
    } catch { box.insertAdjacentHTML('beforeend', `<figure><figcaption>${esc(e.kind)}: unavailable</figcaption></figure>`); }
  }
}

const CHECK_LABEL = { phone_verified: 'Phone verified', device_bound: 'Device bound', document_supported: 'Document accepted', document_not_expired: 'Not expired', required_fields: 'Fields readable', document_consistency: 'Document consistency', liveness: 'Liveness', face_match: 'Face match', duplicate_document: 'Not a duplicate', document_not_blocked: 'Not previously declined' };

async function failureView(v, id) {
  v.innerHTML = '<div class="loading">opening investigation (recorded in the event log)…</div>';
  try {
    const d = await call('GET', `/failures/${id}`);
    const isAdmin = S.admin.role === 'admin';
    const sc = (k) => d.checks.find((c) => c.check_key === k)?.detail?.score ?? null;
    const scoreRow = (label, val, good, reject) => {
      const pct = val === null ? 0 : Math.round(val * 100);
      const c = val === null ? '#3a4756' : val >= good ? '#2fd08a' : reject !== undefined && val < reject ? SEVC.critical : SEVC.medium;
      return `<div class="row2"><span class="mono sm">${label}</span><div class="track"><i style="width:${pct}%;--c:${c}"></i><u style="left:${good * 100}%" title="pass line ${good}"></u>${reject !== undefined ? `<u class="r" style="left:${reject * 100}%" title="hard reject below ${reject}"></u>` : ''}</div>${val === null ? '<span class="sc na">n/a</span>' : `<span class="sc" style="color:${c}">${val.toFixed(2)}</span>`}</div>`;
    };
    const s = d.session;
    const steps = s ? [['Session opened', s.created_at], ['Phone verified', s.phone_verified_at], ['Device confirmed', s.device_authenticated_at], ['Front captured', s.front_at], ['Back captured', s.back_at], ['Selfie + liveness', s.liveness_at], ['Engine decision', s.finalized_at]].filter((x) => x[1]) : [];
    const firstCheck = d.checks[0] || {};
    v.innerHTML = `<div class="crumb"><button id="back">Failed verifications</button> / <span class="mono">${esc(d.userId)}</span> / attempt</div>
      <section class="panel"><div class="det-head"><div class="gauge" style="--v:${d.risk};--c:${riskColor(d.risk)}"><b>${d.risk}</b><small>RISK SCORE</small></div>
        <div style="flex:1;margin-left:6px"><div style="display:flex;gap:8px;align-items:center;margin-bottom:6px">${sevPill(d.severity)}<span class="tag ${d.decisionBasis === 'manual_review' ? 'w' : 'b'}">decided by ${d.decisionBasis === 'manual_review' ? 'reviewer' : 'engine'}</span>${d.current ? '<span class="tag">current record</span>' : '<span class="tag">superseded by a newer attempt</span>'}</div>
          <h2>Verification failed · ${codes(d.reasonCodes)}</h2>
          <div class="mut sm mono" style="margin-top:4px">${esc(d.userId)} · ${esc(prettyLast4(d.phoneLast4))} · ${esc(DOC[s?.document_type] || s?.document_type || '—')} · decided ${stamp(d.decidedAt)} (${ago(d.decidedAt)})</div></div></div></section>

      <div class="grid g2" style="margin-top:12px">
        <section class="panel"><header><h2 class="ph">Why it failed</h2></header><div class="pb why">${d.reasonCodes.map((c) => `<div style="--c:${SEVC[d.severity]}"><b>${esc(c)}</b>${esc(d.explanations[c])}</div>`).join('')}
          ${d.review ? `<div style="--c:${SEVC.medium}"><b>Reviewer: ${esc(d.review.reviewer || 'unknown')} · ${esc(d.review.reviewer_reason_code || '')}</b>${esc(d.review.note || '')}<div class="sm mut mono" style="margin-top:4px">case opened ${stamp(d.review.opened_at)} for ${esc((d.review.reason_codes || []).join(', '))}</div></div>` : ''}</div></section>
        <section class="panel"><header><h2 class="ph">Engine scores</h2><span class="sp mut sm mono">white = pass line · red = hard reject</span></header><div class="pb scorebox">
          ${scoreRow('Face match', sc('face_match'), d.thresholds.faceMatch, d.thresholds.faceRejectBelow)}
          ${scoreRow('Liveness', sc('liveness'), 0.8)}
          ${scoreRow('Doc consistency', sc('document_consistency'), 0.9)}
          <div class="mut sm mono">provider ${esc(firstCheck.provider || '—')} ${esc(firstCheck.provider_version || '')} · models ${esc(Object.values(firstCheck.model_versions || {}).join(', ') || '—')} · ${esc(d.policyVersion || '')}</div></div></section>
      </div>

      <section class="panel" style="margin-top:12px"><header><h2 class="ph">Check results</h2><span class="sp mut sm">${d.checks.filter((c) => c.outcome === 'PASS').length} of ${d.checks.length} passed</span></header>
        <table><thead><tr><th>Check</th><th>Outcome</th><th>Control</th><th>Reason</th><th>Detail</th></tr></thead><tbody>${d.checks.map((c) => `<tr><td>${esc(CHECK_LABEL[c.check_key] || c.check_key)}<div class="mono mut sm">${esc(c.check_key)}</div></td><td><span class="tag ${c.outcome === 'PASS' ? 'g' : c.outcome === 'FAIL' ? 't' : 'w'}">${esc(c.outcome)}</span></td><td class="sm">${c.outcome === 'PASS' ? '<span class="mut">—</span>' : c.terminal ? '<span class="tag t">hard</span>' : '<span class="tag w">soft</span>'}</td><td class="mono sm">${esc(c.reason || '')}</td><td><pre class="json">${esc(Object.keys(c.detail || {}).length ? JSON.stringify(c.detail) : '')}</pre></td></tr>`).join('')}</tbody></table></section>

      <div class="grid g23" style="margin-top:12px">
        <section class="panel"><header><h2 class="ph">Session timeline</h2></header><div class="pb"><ul class="timeline">${steps.map((x, i) => `<li style="--c:${i === steps.length - 1 ? SEVC.critical : '#3ea6ff'}"><div>${x[0]}</div><div class="t">${stamp(x[1])}${i ? ` · +${secs(steps[i - 1][1], x[1])}` : ''}</div></li>`).join('')}</ul>
          <table class="kvt"><tbody>${s?.assisted_by_name ? `<tr><td>Assisted by</td><td>${esc(s.assisted_by_name)}</td></tr>` : ''}<tr><td>Device binding</td><td class="mono">${esc(s?.device_binding_strength || '—')}</td></tr><tr><td>Provider</td><td class="mono">${esc(s?.provider || '—')}</td></tr><tr><td>Country</td><td class="mono">${esc(s?.country_code || '—')}</td></tr><tr><td>Identity data</td><td class="sm">Not kept for failed attempts (data minimisation)</td></tr></tbody></table></div></section>
        <section class="panel"><header><h2 class="ph">Evidence</h2><span class="sp mut sm">click to enlarge · access is logged</span></header><div class="pb"><div class="imgs" id="ev"></div></div></section>
      </div>

      <div class="grid g2" style="margin-top:12px">
        <section class="panel"><header><h2 class="ph">All attempts by this user</h2><span class="sp mut sm">${d.history.length} total</span></header>
          <table><thead><tr><th>#</th><th>Started</th><th>Document</th><th>Status</th><th>Reasons</th></tr></thead><tbody>${d.history.map((h, i) => `<tr class="${h.status === 'FAILED' && h.id !== d.id ? 'row hrow' : ''}" data-id="${h.id}" ${h.id === d.id ? 'style="background:#12243a"' : ''}><td class="mono mut">${i + 1}</td><td class="mono sm">${stamp(h.created_at)}</td><td>${esc(DOC[h.document_type] || h.document_type || '—')}</td><td><span class="tag ${h.status === 'VERIFIED' ? 'g' : h.status === 'FAILED' ? 't' : 'w'}">${esc(h.status)}</span></td><td>${codes(h.reason_codes)}</td></tr>`).join('')}</tbody></table></section>
        <section class="panel"><header><h2 class="ph">Document blocks</h2><span class="sp mut sm">a declined document can’t be used again</span></header><div class="pb">
          ${d.blocks.length ? `<table><thead><tr><th>Document</th><th>Reason</th><th>Since</th><th></th></tr></thead><tbody>${d.blocks.map((b) => `<tr><td>${esc(DOC[b.document_type] || b.document_type)}</td><td class="mono sm">${esc(b.reason_code)}</td><td class="mono sm">${stamp(b.created_at)}</td><td>${b.lifted_at ? `<span class="tag g" title="${esc(b.lift_note || '')}">lifted by ${esc(b.lifted_by || '')}</span>` : isAdmin ? `<button class="ghostbtn lift" data-b="${b.id}">Lift block</button>` : '<span class="tag t">active</span>'}</td></tr>`).join('')}</tbody></table>` : '<span class="mut">No blocks. This failure was about the person (for example liveness), so they can retry with the same document.</span>'}
          <div id="lm"></div></div></section>
      </div>

      ${d.appeal ? `<section class="panel" style="margin-top:12px"><header><h2 class="ph">Appeal</h2><span class="sp"><button class="ghostbtn" id="goap">Open appeal →</button></span></header><div class="pb"><div class="mut sm">${esc(d.appeal.state)} · opened ${stamp(d.appeal.openedAt)} · due ${stamp(d.appeal.dueAt)}${d.appeal.hard ? ' · hard control' : ''}</div>${d.appeal.note ? `<p style="margin-top:6px">“${esc(d.appeal.note)}”</p>` : ''}</div></section>` : ''}
      <section class="panel" style="margin-top:12px"><header><h2 class="ph">State transitions</h2></header><div class="stream" style="max-height:none" tabindex="0" role="log" aria-label="State transitions">${d.transitions.map((t) => `<div><span class="ts">${hms(t.created_at)}</span><span class="ac" style="color:${ACTOR[t.actor_type] || '#8fa1b3'}">${esc(t.actor_type)}</span><span class="ev">${esc(t.from_status || '∅')} → ${esc(t.to_status)} <em>${esc((t.reason_codes || []).join(', '))}${t.note ? ` · “${esc(t.note)}”` : ''}</em></span></div>`).join('')}</div></section>`;
    v.querySelector('#back').onclick = () => failures(v);
    v.querySelector('#goap')?.addEventListener('click', () => appealView(v, d.appeal.id));
    v.querySelectorAll('.hrow').forEach((r) => (r.onclick = () => failureView(v, r.dataset.id)));
    v.querySelectorAll('.lift').forEach((b) => (b.onclick = () => {
      const lm = v.querySelector('#lm');
      lm.innerHTML = `<form class="frm" id="lf" style="margin-top:10px"><textarea id="ln" aria-label="Reason for lifting the block" rows="2" placeholder="Why lift this block? At least 10 characters, recorded in the event log."></textarea><div style="display:flex;gap:8px"><button class="btn">Lift block</button><button type="button" class="btn ghost" id="lc">Cancel</button></div><div id="lerr"></div></form>`;
      lm.querySelector('#lc').onclick = () => (lm.innerHTML = '');
      lm.querySelector('#lf').onsubmit = async (e) => {
        e.preventDefault();
        try { await call('POST', `/blocks/${b.dataset.b}/lift`, { json: { note: lm.querySelector('#ln').value } }); failureView(v, id); }
        catch (x) { msg(lm.querySelector('#lerr'), x.code === 'NOTE_REQUIRED' ? 'Write a reason of at least 10 characters.' : x.message); }
      };
    }));
    loadEvidence(v.querySelector('#ev'), d.evidence);
  } catch (e) { v.innerHTML = `<div class="crumb"><button id="back">Failed verifications</button></div><div class="err">${esc(e.message)}</div>`; v.querySelector('#back').onclick = () => failures(v); }
}

/* ---------------- review queue ---------------- */
async function queue(v, resolved = false) {
  v.innerHTML = head(resolved ? 'Resolved cases' : 'Review queue', '') + '<div class="loading">loading…</div>';
  try {
    const r = await call('GET', `/reviews?resolved=${resolved}`);
    const rows = r.cases.map((c) => `<tr class="row" data-id="${c.id}"><td><div class="usr">${avatar(c.userId)}<span class="mono">${esc(c.userId)}</span></div></td><td>${codes(c.reasonCodes, 'w')}</td><td>${resolved ? `<span class="tag ${c.resolution === 'approve' ? 'g' : 't'}">${esc(c.resolution)}</span>` : c.overridable ? '<span class="tag w">reviewable</span>' : '<span class="tag t">hard control</span>'}</td><td class="mono mut sm">${stamp(c.openedAt)}</td><td class="mono sm">${ago(c.openedAt)}</td></tr>`).join('');
    v.innerHTML = head(resolved ? 'Resolved cases' : 'Review queue', resolved ? 'Cases a person has already decided.' : 'Cases the engine could not decide on its own. Oldest first.', `<button class="ghostbtn" id="tg">${resolved ? 'Show open' : 'Show resolved'}</button>${refreshBtn}`) +
      `<section class="panel">${rows ? `<table><thead><tr><th>User</th><th>Reasons</th><th>${resolved ? 'Result' : 'Override'}</th><th>Opened</th><th>Age</th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="empty"><b>${resolved ? 'Nothing resolved yet' : 'Queue is empty'}</b>${resolved ? 'Decided cases will appear here.' : 'No cases are waiting for review.'}</div>`}</section>`;
    v.querySelector('#tg').onclick = () => queue(v, !resolved);
    v.querySelector('#rf').onclick = () => queue(v, resolved);
    v.querySelectorAll('.row').forEach((r2) => (r2.onclick = () => caseView(v, r2.dataset.id)));
  } catch (e) { v.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

async function caseView(v, id) {
  v.innerHTML = '<div class="loading">opening case (recorded in the event log)…</div>';
  try {
    const c = await call('GET', `/reviews/${id}`);
    const idt = c.identity || {};
    const open = !c.resolvedAt;
    const isDup = !!c.duplicate || (c.reasonCodes || []).includes('DUPLICATE_DOCUMENT');
    const isAdm = S.admin.role === 'admin';
    const canApprove = c.overridable || (isDup && isAdm);
    const dupPanel = c.duplicate ? (() => {
      const h = c.duplicate.holder, a = c.duplicate.applicant;
      const row = (label, x, y, same) => `<tr><td>${label}</td><td>${esc(x ?? '—')}</td><td>${esc(y ?? '—')}</td><td>${same === undefined ? '' : same ? '<span class="tag g">same</span>' : '<span class="tag w">different</span>'}</td></tr>`;
      const date = (d) => (d ? stamp(d) : '—');
      return `<section class="panel" style="margin-top:12px;border-left:3px solid ${SEVC.high}"><header><h2 class="ph">Two accounts, one document</h2><span class="sp mut sm">the same ID is on both</span></header><div class="pb">
        <p class="sm mut" style="margin:0 0 10px">One of these people is the real owner, or both are the same person starting again, or one of them is using a stolen ID. Compare them, then ask the applicant to prove ownership in person.</p>
        <table><thead><tr><th></th><th>Holds it now</th><th>Applying now</th><th></th></tr></thead><tbody>
        ${row('Account', h.userId, a.userId)}${row('Name on the document', h.name, a.name, c.duplicate.sameName)}${row('Date of birth', h.dateOfBirth, a.dateOfBirth, c.duplicate.sameDateOfBirth)}
        ${row('Phone ends in', h.phoneLast4, a.phoneLast4)}${row('Account created', date(h.accountCreated), date(a.accountCreated))}${row('Status', h.status, a.status)}${row('Verified', date(h.verifiedAt), date(a.verifiedAt))}
        ${row('Face match score', h.faceScore == null ? null : h.faceScore.toFixed(2), a.faceScore == null ? null : a.faceScore.toFixed(2))}</tbody></table>
        <p class="sm mut" style="margin:10px 0 0">If you approve the applicant, the account that held it first is suspended. If you reject, the applicant's document is blocked and the first account is untouched.</p></div></section>`;
    })() : '';
    v.innerHTML = `<div class="crumb"><button id="back">Review queue</button> / <span class="mono">${esc(c.userId)}</span></div>
      ${head('Case review', `<span class="mono">${esc(c.userId)}</span> · opened ${ago(c.openedAt)}`, open ? (c.overridable ? '<span class="tag w">reviewable</span>' : '<span class="tag t">hard control</span>') : '<span class="tag g">resolved</span>')}
      <div class="grid g2">
      <section class="panel"><header><h2 class="ph">Identity read from the document</h2></header><div class="pb"><table class="kvt"><tbody>${Object.entries(idt).map(([k, x]) => `<tr><td>${esc(k.replace(/_/g, ' '))}</td><td class="mono">${esc(typeof x === 'object' ? JSON.stringify(x) : x)}</td></tr>`).join('') || '<tr><td>No data</td></tr>'}</tbody></table></div></section>
      <section class="panel"><header><h2 class="ph">Automated checks</h2></header><table><tbody>${c.checks.map((k) => `<tr><td>${esc(CHECK_LABEL[k.check_key] || k.check_key)}</td><td><span class="tag ${k.outcome === 'PASS' ? 'g' : k.terminal ? 't' : 'w'}">${esc(k.outcome)}</span></td><td class="mono sm mut">${esc(k.reason || '')}${typeof k.detail?.score === 'number' ? ` · score ${k.detail.score.toFixed(2)}` : ''}</td></tr>`).join('')}</tbody></table></section></div>
      ${dupPanel}
      <section class="panel" style="margin-top:12px"><header><h2 class="ph">Evidence</h2><span class="sp mut sm">click to enlarge</span></header><div class="pb"><div class="imgs" id="ev"></div></div></section>
      <section class="panel" style="margin-top:12px"><header><h2 class="ph">Decision</h2></header><div class="pb">${open ? `
        ${isDup ? (isAdm ? '<div class="note w">A document claimed by two accounts. Approve only after you have checked the original document and the person\u2019s face in person.</div>' : '<div class="note w">A document claimed by two accounts. Only an administrator can decide this. Ask one to take it.</div>') : c.overridable ? '' : '<div class="note w">This case contains a hard control. It cannot be approved, only rejected.</div>'}
        <div class="mut sm" style="margin-bottom:8px">Rejecting blocks this document for the user, so they must use a different one next time.</div>
        ${isDup && !isAdm ? '' : `<form class="frm" id="rs"><select id="dec" aria-label="Decision"><option value="reject">Reject</option>${canApprove ? '<option value="approve">Approve</option>' : ''}</select>
        <select id="rc" aria-label="Reason code"></select>${isDup ? '<div id="ownrow" hidden><label style="display:flex;gap:8px;align-items:flex-start"><input type="checkbox" id="own"><span>I checked the original document and this person\u2019s face in person, and they own it.</span></label></div>' : ''}<textarea id="nt" aria-label="Note explaining the decision" rows="3" placeholder="Note explaining the decision (at least 10 characters)" required></textarea><button class="btn">Record decision</button><div id="m"></div></form>`}` : `<b>Resolved</b> · ${stamp(c.resolvedAt)}`}</div></section>`;
    v.querySelector('#back').onclick = () => queue(v);
    const evBox = v.querySelector('#ev');
    if (open) {
      const REASONS = { approve: ['REVIEWER_CONFIRMED_MATCH', 'DOCUMENT_CHECKED_MANUALLY'], reject: ['FACE_MISMATCH_CONFIRMED', 'DOCUMENT_INCONSISTENT', 'DOCUMENT_UNREADABLE', 'SUSPECTED_FRAUD', 'OTHER'] };
      const dec = v.querySelector('#dec'), rc = v.querySelector('#rc');
      if (!dec) { loadEvidence(evBox, c.evidence); return; }
      const own = v.querySelector('#own'), ownrow = v.querySelector('#ownrow');
      const fill = () => { rc.innerHTML = REASONS[dec.value].map((r) => `<option>${r}</option>`).join(''); if (ownrow) ownrow.hidden = dec.value !== 'approve'; };
      dec.onchange = fill; fill();
      const key = idem();
      v.querySelector('#rs').onsubmit = async (e) => {
        e.preventDefault();
        const m = v.querySelector('#m');
        try {
          const r = await call('POST', `/reviews/${id}/resolve`, { json: { decision: dec.value, reasonCode: rc.value, note: v.querySelector('#nt').value, ...(isDup && dec.value === 'approve' ? { ownershipChecked: !!own?.checked } : {}) }, headers: { 'idempotency-key': key } });
          msg(m, `Recorded. The user is now ${r.status}.`, true);
          setTimeout(() => queue(v), 900);
        } catch (x) {
          msg(m, { OWN_ASSISTED_CASE: 'You helped this person, so another member of staff must decide.', NOT_OVERRIDABLE: 'This case holds a hard control and cannot be approved.', ADMIN_ONLY: 'Only an administrator can decide this case.', OWNERSHIP_CHECK_REQUIRED: 'Tick the box to confirm you checked ownership in person.', ALREADY_RESOLVED: 'Someone already resolved this case.', NOTE_REQUIRED: 'Write a note of at least 10 characters.' }[x.code] || x.message);
        }
      };
    }
    loadEvidence(evBox, c.evidence);
  } catch (e) { v.innerHTML = `<div class="crumb"><button id="back">Review queue</button></div><div class="err">${esc(e.message)}</div>`; v.querySelector('#back').onclick = () => queue(v); }
}

/* ---------------- appeals ---------------- */
async function appealsView(v, resolved = false) {
  v.innerHTML = head('Appeals', '') + '<div class="loading">loading…</div>';
  try {
    const r = await call('GET', `/appeals?resolved=${resolved}`);
    const st = r.stats;
    const rows = r.appeals.map((a) => `<tr class="row" data-id="${a.id}"><td><div class="usr">${avatar(a.userId)}<span class="mono">${esc(a.userId)}</span></div></td><td>${esc(DOC[a.documentType] || a.documentType || '—')}</td><td>${codes(a.reasonCodes)}${a.hard ? ' <span class="tag t">hard control</span>' : ''}</td><td>${resolved ? `<span class="tag ${a.state === 'overturned' ? 'g' : 'b'}">${esc(a.state)}</span>` : a.overdue ? '<span class="tag t">overdue</span>' : `<span class="mono sm">due ${stamp(a.dueAt)}</span>`}</td><td class="mono mut">${ago(a.openedAt)}</td></tr>`).join('');
    v.innerHTML = head('Appeals', resolved ? 'Appeals a person has already decided.' : 'People who asked for a second look at a failed attempt. Soonest due first.', `<button class="ghostbtn" id="tg">${resolved ? 'Show open' : 'Show decided'}</button>${refreshBtn}`) +
      `<div class="kpis"><div class="kpi" style="--c:${SEVC.medium}"><span>Open</span><b>${st.open}</b><small>${st.overdue ? `${st.overdue} past the target time` : 'none overdue'}</small></div><div class="kpi" style="--c:#2fd08a"><span>Overturn rate</span><b>${st.overturnRate === null ? '—' : Math.round(st.overturnRate * 100) + '%'}</b><small>${st.overturned} overturned · ${st.upheld} upheld</small></div></div>` +
      `<section class="panel">${rows ? `<table><thead><tr><th>User</th><th>Document</th><th>Why it failed</th><th>${resolved ? 'Result' : 'Due'}</th><th>Opened</th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="empty"><b>${resolved ? 'Nothing decided yet' : 'No open appeals'}</b>${resolved ? '' : 'When someone asks for a second look it appears here.'}</div>`}</section>`;
    v.querySelector('#tg').onclick = () => appealsView(v, !resolved);
    v.querySelector('#rf').onclick = () => appealsView(v, resolved);
    v.querySelectorAll('.row').forEach((r2) => (r2.onclick = () => appealView(v, r2.dataset.id)));
  } catch (e) { v.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

async function appealView(v, id) {
  v.innerHTML = '<div class="loading">opening appeal (recorded in the event log)…</div>';
  try {
    const a = await call('GET', `/appeals/${id}`);
    const open = a.state === 'open';
    const isAdmin = S.admin.role === 'admin';
    const canOverturn = !a.hard || isAdmin;
    v.innerHTML = `<div class="crumb"><button id="back">Appeals</button> / <span class="mono">${esc(a.userId)}</span></div>
      ${head('Appeal', `<span class="mono">${esc(a.userId)}</span> · ${esc(prettyLast4(a.phoneLast4))} · opened ${ago(a.openedAt)}`, `${a.hard ? '<span class="tag t">hard control</span> ' : ''}${open ? (a.overdue ? '<span class="tag t">overdue</span>' : `<span class="tag w">due ${stamp(a.dueAt)}</span>`) : `<span class="tag ${a.state === 'overturned' ? 'g' : 'b'}">${esc(a.state)}</span>`}`)}
      <div class="grid g2">
        <section class="panel"><header><h2 class="ph">What the person said</h2></header><div class="pb">${a.note ? `<p>“${esc(a.note)}”</p>` : '<p class="mut">They did not add a note.</p>'}</div></section>
        <section class="panel"><header><h2 class="ph">Why it failed</h2></header><div class="pb why">${a.reasonCodes.map((c) => `<div style="--c:${SEVC.high}"><b>${esc(c)}</b>${esc(a.explanations[c])}</div>`).join('')}</div></section>
      </div>
      <section class="panel" style="margin-top:12px"><header><h2 class="ph">Automated checks</h2></header><table><tbody>${a.checks.map((k) => `<tr><td>${esc(CHECK_LABEL[k.check_key] || k.check_key)}</td><td><span class="tag ${k.outcome === 'PASS' ? 'g' : k.terminal ? 't' : 'w'}">${esc(k.outcome)}</span></td><td class="mut sm">${esc(k.reason || '')}</td></tr>`).join('')}</tbody></table></section>
      <section class="panel" style="margin-top:12px"><header><h2 class="ph">Evidence</h2><span class="sp mut sm">click to enlarge · access is logged</span></header><div class="pb"><div class="imgs" id="ev"></div></div></section>
      <section class="panel" style="margin-top:12px"><header><h2 class="ph">Decision</h2></header><div class="pb">${open ? `
        <div class="mut sm" style="margin-bottom:8px"><b>Overturn</b> lifts the document block this attempt caused and gives the person one free retry. <b>Uphold</b> keeps the result.</div>
        ${canOverturn ? '' : '<div class="note w">This failure is a hard control (duplicate document, blocked document, suspected fraud or failed liveness). Only an admin can overturn it. You can uphold it.</div>'}
        <form class="frm" id="rs"><select id="dec" aria-label="Decision"><option value="uphold">Uphold</option>${canOverturn ? '<option value="overturn">Overturn</option>' : ''}</select>
        <select id="rc" aria-label="Reason code"></select><textarea id="nt" aria-label="Note explaining the decision" rows="3" placeholder="Note explaining the decision (at least 10 characters)" required></textarea><button class="btn">Record decision</button><div id="m"></div></form>` : `<b>${esc(a.state)}</b> · ${stamp(a.resolvedAt)} by ${esc(a.reviewer || 'unknown')} · <span class="mono">${esc(a.reviewerReasonCode || '')}</span><p style="margin-top:6px">${esc(a.reviewerNote || '')}</p>${a.state === 'overturned' ? `<div class="mut sm" style="margin-top:6px">${a.retryUsed ? 'The free retry has been used.' : 'The free retry has not been used yet.'}</div>` : ''}`}</div></section>
      ${a.otherAttempts.length ? `<section class="panel" style="margin-top:12px"><header><h2 class="ph">Other attempts by this person</h2></header><table><tbody>${a.otherAttempts.map((o) => `<tr><td><span class="tag ${o.status === 'VERIFIED' ? 'g' : 't'}">${esc(o.status)}</span></td><td>${codes(o.reasonCodes)}</td><td class="mono mut">${stamp(o.decidedAt)}</td></tr>`).join('')}</tbody></table></section>` : ''}`;
    v.querySelector('#back').onclick = () => appealsView(v);
    const evBox = v.querySelector('#ev');
    if (open) {
      const REASONS = { overturn: ['OLD_ID_PHOTO', 'POOR_IMAGE_QUALITY', 'NAME_CHANGED', 'SAME_PERSON_CONFIRMED', 'OTHER'], uphold: ['MISMATCH_CONFIRMED', 'DUPLICATE_CONFIRMED', 'DOCUMENT_INCONSISTENT', 'SUSPECTED_FRAUD', 'OTHER'] };
      const dec = v.querySelector('#dec'), rc = v.querySelector('#rc');
      const fill = () => (rc.innerHTML = REASONS[dec.value].map((r) => `<option>${r}</option>`).join(''));
      dec.onchange = fill; fill();
      const key = idem();
      v.querySelector('#rs').onsubmit = async (e) => {
        e.preventDefault();
        const m = v.querySelector('#m');
        try {
          const r = await call('POST', `/appeals/${id}/resolve`, { json: { decision: dec.value, reasonCode: rc.value, note: v.querySelector('#nt').value }, headers: { 'idempotency-key': key } });
          msg(m, r.state === 'overturned' ? `Recorded. The person can try again${r.blocksLifted ? ' and the document block is lifted' : ''}.` : 'Recorded. The result stands.', true);
          setTimeout(() => appealsView(v), 900);
        } catch (x) {
          msg(m, { OWN_ASSISTED_CASE: 'You helped this person, so another member of staff must decide.', ADMIN_REQUIRED: 'Only an admin can overturn a hard control.', ALREADY_RESOLVED: 'Someone already decided this appeal.', NOTE_REQUIRED: 'Write a note of at least 10 characters.' }[x.code] || x.message);
        }
      };
    }
    loadEvidence(evBox, a.evidence); // not awaited: leaving the page while photos load must not break anything
  } catch (e) { v.innerHTML = `<div class="crumb"><button id="back">Appeals</button></div><div class="err">${esc(e.message)}</div>`; v.querySelector('#back').onclick = () => appealsView(v); }
}

/* ---------------- assisted checks ---------------- */
async function assistView(v) {
  v.innerHTML = head('Assisted checks', '') + '<div class="loading">loading…</div>';
  try {
    const r = await call('GET', '/assisted');
    const ST = { VERIFIED: 'g', FAILED: 't', UNDER_REVIEW: 'w', IN_PROGRESS: 'b', PENDING: 'b' };
    const rows = r.items.map((i) => `<tr><td><div class="usr">${avatar(i.userId)}<span class="mono">${esc(i.userId)}</span></div></td><td>${esc(i.staff)}</td><td>${esc(DOC[i.documentType] || i.documentType)}</td><td><span class="tag ${ST[i.status] || 'b'}">${esc(i.status)}</span> ${codes(i.reasonCodes)}</td><td class="mono mut">${stamp(i.startedAt)}</td></tr>`).join('');
    const staffRows = Object.entries(r.byStaff).sort((a, b) => b[1] - a[1]).map(([n, c]) => `<div class="hbar"><span class="t">${esc(n)}</span><div class="bar"><i style="width:${(c / Math.max(...Object.values(r.byStaff))) * 100}%;--c:#5fb3ff"></i></div><b>${c}</b></div>`).join('');
    v.innerHTML = head('Assisted checks', 'Help someone who cannot use the app alone. They still type their own code and agree themselves; you stay with them. Each check is recorded under your name, and you cannot decide a review or appeal for someone you helped.', refreshBtn) +
      `<div class="grid g32"><section class="panel"><header><h2 class="ph">Start an assisted check</h2></header><div class="pb" id="ac">
        <ol class="steps"><li>Create a staff code. It works once, for 15 minutes.</li><li>Open the app on the branch device with that code.</li><li>Hand the device to the person to read the notice, tick the box and type the code from their phone.</li><li>Help them take the ID photos and selfie. Press <b>Finish and sign out</b> at the end.</li></ol>
        <button class="btn" id="mk">Create staff code</button><div id="codebox"></div></div></section>
        <section class="panel"><header><h2 class="ph">Assisted checks by staff member</h2></header><div class="pb">${staffRows ? `<div class="hbars">${staffRows}</div>` : '<span class="mut">None yet.</span>'}</div></section></div>
      <section class="panel" style="margin-top:12px"><header><h2 class="ph">Recent assisted checks</h2></header>${rows ? `<table><thead><tr><th>Person</th><th>Helped by</th><th>Document</th><th>Outcome</th><th>Started</th></tr></thead><tbody>${rows}</tbody></table>` : '<div class="empty"><b>No assisted checks yet</b>They appear here once someone has been helped.</div>'}</section>`;
    v.querySelector('#rf').onclick = () => assistView(v);
    v.querySelector('#mk').onclick = async () => {
      const box = v.querySelector('#codebox');
      try {
        const c = await call('POST', '/assist');
        const url = new URL(`../?assist=${encodeURIComponent(c.code)}`, location.href).href;
        box.innerHTML = `<div class="codebig" aria-live="polite"><span class="mut sm">Staff code · valid until ${hms(c.expiresAt)}</span><b class="mono">${esc(c.code)}</b><a class="btn ghostbtn" href="${esc(url)}" target="_blank" rel="noopener">Open the app with this code →</a></div>`;
      } catch (x) { box.innerHTML = `<div class="err">${esc(x.message)}</div>`; }
    };
  } catch (e) { v.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

/* ---------------- user lookup ---------------- */
function users(v) {
  v.innerHTML = head('User lookup', 'Find someone by phone number. The number is hashed before lookup and never stored in the clear. Suspend and reinstate are recorded with your reason.') +
    `<section class="panel"><div class="pb"><form class="frm" id="lk" style="grid-template-columns:1fr auto"><input id="ph" type="tel" aria-label="Phone number" placeholder="(868) 555-0142" autocomplete="off" required><button class="btn">${I.users}Look up</button></form><div id="m"></div><div id="res"></div></div></section>`;
  const ph = v.querySelector('#ph');
  ph.addEventListener('input', () => formatAsTyped(ph));
  v.querySelector('#lk').onsubmit = async (e) => {
    e.preventDefault();
    const m = v.querySelector('#m'), res = v.querySelector('#res');
    msg(m, ''); res.innerHTML = '';
    try {
      const u = await call('POST', '/users/lookup', { json: { phone: ph.value } });
      res.innerHTML = `<div class="usr" style="margin:16px 0 8px">${avatar(u.userId)}<div><b class="mono">${esc(u.userId)}</b><div class="sm mut">Created ${stamp(u.createdAt)}</div></div></div>
        <table class="kvt"><tbody><tr><td>Phone</td><td class="mono">${esc(prettyLast4(u.phoneLast4))}</td></tr><tr><td>Created</td><td class="mono">${stamp(u.createdAt)}</td></tr></tbody></table>
        <form class="frm" id="act" style="margin-top:12px"><textarea id="rn" aria-label="Reason" rows="2" placeholder="Reason (at least 10 characters, recorded in the event log)"></textarea><div style="display:flex;gap:8px"><button class="btn dng" data-a="suspend">Suspend</button><button class="btn ghost" data-a="reinstate">Reinstate</button></div></form>`;
      res.querySelectorAll('[data-a]').forEach((b) => (b.onclick = async (ev) => {
        ev.preventDefault();
        try { const r = await call('POST', `/users/${u.userId}/${b.dataset.a}`, { json: { reason: res.querySelector('#rn').value } }); msg(m, `Done. Record is now ${r.status}.`, true); }
        catch (x) { msg(m, x.code === 'ILLEGAL_STATE' ? 'That action isn’t possible in the record’s current state.' : x.code === 'NOT_FOUND' ? 'This user has no verification record yet.' : x.message); }
      }));
    } catch (x) { msg(m, x.code === 'NOT_FOUND' ? 'No user with that number.' : x.code === 'INVALID_PHONE' ? 'Enter the full 10-digit number, area code first.' : x.message); }
  };
}

/* ---------------- event log ---------------- */
async function audit(v) {
  v.innerHTML = head('Event log', '') + '<div class="loading">verifying hash chain…</div>';
  try {
    const [a, ok] = await Promise.all([call('GET', '/audit?limit=200'), call('GET', '/audit/verify')]);
    const draw = (q) => a.entries.filter((e) => !q || `${e.action} ${e.actor_type} ${e.subject_type} ${e.subject_id}`.toLowerCase().includes(q)).map((e) => `<tr><td class="mono mut">${e.seq}</td><td class="mono sm">${stamp(e.ts)}</td><td><span class="mono sm" style="color:${ACTOR[e.actor_type] || '#8fa1b3'}">● ${esc(e.actor_type)}</span></td><td class="mono">${esc(e.action)}</td><td class="mono sm mut">${esc(e.subject_type || '')} ${esc(e.subject_id || '')}</td><td class="mono sm mut" title="${esc(e.hash)}">${esc(String(e.hash || '').slice(0, 12))}…</td></tr>`).join('');
    v.innerHTML = head('Event log', 'Every action is hash-chained to the one before it, so edits or deletions are detectable.', `<span class="tag ${ok.ok ? 'g' : 't'}">${ok.ok ? `chain intact · ${ok.checked} entries checked` : `BROKEN at entry ${ok.brokenAtSeq}`}</span>${refreshBtn}`) +
      `<section class="panel"><div class="filters"><input id="q" aria-label="Filter the event log" placeholder="Filter: action, actor or subject (e.g. document.blocked)"><span class="mut mono sm" style="margin-left:auto">latest ${a.entries.length}</span></div><div class="tw" style="max-height:none"><table><thead><tr><th>Seq</th><th>Time</th><th>Actor</th><th>Action</th><th>Subject</th><th>Hash</th></tr></thead><tbody id="tb">${draw('')}</tbody></table></div></section>`;
    v.querySelector('#rf').onclick = () => audit(v);
    v.querySelector('#q').oninput = (e) => (v.querySelector('#tb').innerHTML = draw(e.target.value.trim().toLowerCase()));
  } catch (e) { v.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

S.token && S.admin ? shell() : login();


/* ---------------- my account ---------------- */
async function accountView(v) {
  v.innerHTML = head('My account', 'Your sign-in security.') + '<div class="loading">loading…</div>';
  try {
    const me = await call('GET', '/me');
    v.innerHTML = head('My account', `${esc(me.name)} · ${esc(me.email)} · ${esc(me.role)}`) + `<div class="grid g32">
      <section class="panel"><header><h2 class="ph">Change password</h2></header><div class="pb"><form class="frm" id="pf">
        <input id="p0" type="password" aria-label="Current password" placeholder="Current password" autocomplete="current-password" required>
        <input id="p1" type="password" aria-label="New password" placeholder="New password (12+ characters)" autocomplete="new-password" required>
        <input id="p2" type="password" aria-label="Repeat new password" placeholder="Repeat new password" autocomplete="new-password" required>
        <button class="btn">Change password</button><div id="pm"></div></form>
        <p class="sm mut">Changing it signs you out everywhere else.</p></div></section>
      <section class="panel"><header><h2 class="ph">Authenticator app</h2></header><div class="pb" id="mb">${me.mfaEnabled ? '<span class="tag g">ON</span> <span class="mut sm">A code from your app is asked for at every sign-in. If you lose your phone, an administrator can reset this.</span>' : '<p class="mut sm" style="margin-top:0">Not set up. Add a second step so a stolen password is not enough.</p><button class="btn" id="mk">Set up</button>'}</div></section></div>
      <section class="panel" style="margin-top:12px"><header><h2 class="ph">This session</h2></header><div class="pb"><p class="sm mut" style="margin-top:0">You are signed out after 30 minutes without activity, and after 8 hours at most. At most three sessions can be open at once.</p><button class="btn ghost" id="sx">Sign out now</button></div></section>`;
    v.querySelector('#sx').onclick = () => signOut();
    v.querySelector('#pf').onsubmit = async (e) => {
      e.preventDefault();
      const pm = v.querySelector('#pm');
      if (v.querySelector('#p1').value !== v.querySelector('#p2').value) return msg(pm, 'The two new passwords are different.');
      try { await call('POST', '/password', { json: { current: v.querySelector('#p0').value, next: v.querySelector('#p1').value } }); e.target.reset(); msg(pm, 'Password changed. Other devices were signed out.', true); }
      catch (x) { msg(pm, x.code === 'RATE_LIMITED' ? 'Too many attempts. Try again later.' : x.message); }
    };
    const mk = v.querySelector('#mk');
    if (mk) mk.onclick = () => mfaSetup(v.querySelector('#mb'), () => accountView(v));
  } catch (e) { v.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

/* ---------------- staff accounts (administrators) ---------------- */
/** Two-click confirmation. window.confirm is blocked in some embedded viewers, so the button itself asks. */
function arm(b, label) {
  if (b.dataset.armed) return true;
  const old = b.textContent;
  b.dataset.armed = '1'; b.textContent = label; b.classList.add('dng');
  setTimeout(() => { delete b.dataset.armed; b.textContent = old; b.classList.remove('dng'); }, 4000);
  return false;
}
const ALERT_TITLE = {
  sms_pumping_suspected: 'Many text codes requested in one block or network',
  sms_budget_warning: 'Text-message budget is 80% used today',
  sms_budget_reached: 'Text-message budget reached: sending paused',
  staff_password_spray: 'Many addresses guessing one staff password',
  evidence_bulk_view: 'A staff member is opening many ID photos',
  assist_volume: 'A staff member is making many assisted-check codes',
  duplicate_document: 'The same ID document was used by different accounts',
};
const ALERT_HELP = {
  sms_pumping_suspected: 'Someone may be asking for codes to numbers they earn money from. The offending block or network is already limited. Check the text-message bill.',
  sms_budget_reached: 'No more codes are sent until tomorrow. If this is real demand, raise the budget; if not, look for the network doing it.',
  staff_password_spray: 'That account now only accepts sign-ins from addresses it has used before. Ask the person if they are locked out, then reset their password if unsure.',
  evidence_bulk_view: 'Ask the person why they needed these photos. The event log shows exactly which ones they opened.',
  assist_volume: 'Check the helper is only verifying people who are in front of them.',
  duplicate_document: 'Open the case in the Review queue. It shows both accounts side by side. An administrator decides after the applicant proves ownership in person.',
};
async function alertsView(v) {
  v.innerHTML = head('Security alerts', 'Signs that someone may be attacking the system or misusing access. Close each one with a note once you have looked.') + '<div class="loading">loading…</div>';
  try {
    const open = (await call('GET', '/alerts?resolved=false')).alerts, done = (await call('GET', '/alerts?resolved=true')).alerts.slice(0, 15);
    const canClose = S.admin.role === 'admin';
    const card = (a) => `<section class="panel" style="margin-bottom:12px;border-left:3px solid ${SEVC[a.severity] ?? SEVC.low}"><div style="padding:14px 16px">
      <div class="tags"><span class="tag ${a.severity === 'high' ? 't' : 'w'}">${esc(a.severity)}</span> <b>${esc(ALERT_TITLE[a.kind] ?? a.kind)}</b>${a.count > 1 ? ` <span class="mut sm">· seen ${a.count} times</span>` : ''}</div>
      <p class="sm mut" style="margin:6px 0">${esc(ALERT_HELP[a.kind] ?? '')}</p>
      <div class="mono sm mut">${esc(Object.entries(a.detail || {}).map(([k, x]) => `${k}: ${x}`).join(' · '))}</div>
      <div class="sm mut" style="margin-top:6px">first ${ago(a.firstSeen)} · last ${ago(a.lastSeen)}${a.resolved ? ` · closed by ${esc(a.resolvedBy ?? 'staff')}: ${esc(a.note ?? '')}` : ''}</div>
      ${!a.resolved && canClose ? `<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap"><label class="sr-only" for="n-${esc(a.id)}">Note for closing this alert</label><input id="n-${esc(a.id)}" style="flex:1;min-width:180px" placeholder="What did you check or do?" maxlength="500"><button class="ghostbtn" data-close="${esc(a.id)}">Close alert</button></div>` : ''}</div></section>`;
    v.innerHTML = head('Security alerts', 'Signs that someone may be attacking the system or misusing access. Close each one with a note once you have looked.', refreshBtn) + '<div id="out"></div>' +
      (open.length ? open.map(card).join('') : '<section class="panel"><div class="empty" style="padding:24px">No open alerts.</div></section>') +
      (done.length ? `<h2 class="sm mut" style="margin:18px 0 8px">Recently closed</h2>${done.map(card).join('')}` : '');
    v.querySelector('#rf').onclick = () => alertsView(v);
    v.querySelectorAll('[data-close]').forEach((b) => (b.onclick = async () => {
      const id = b.dataset.close, note = v.querySelector(`[id="n-${id}"]`).value.trim();
      try { await call('POST', `/alerts/${id}/resolve`, { json: { note } }); alertsView(v); }
      catch (x) { v.querySelector('#out').innerHTML = `<div class="err" role="alert">${esc(x.message)}</div>`; }
    }));
  } catch (e) { v.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}

async function staffView(v) {
  v.innerHTML = head('Staff accounts', 'Reset a colleague’s password, clear a lost authenticator, or switch an account off.') + '<div class="loading">loading…</div>';
  try {
    const r = await call('GET', '/staff');
    const rows = r.staff.map((m) => {
      const me = m.id === S.admin.id;
      return `<tr><td><div class="usr">${avatar(m.email, m.name)}<span><b>${esc(m.name)}</b><div class="mono mut sm">${esc(m.email)}</div></span></div></td><td>${esc(m.role)}</td><td>${m.mfaEnabled ? '<span class="tag g">on</span>' : '<span class="tag w">off</span>'}</td><td>${m.disabled ? '<span class="tag t">disabled</span>' : m.locked ? '<span class="tag w">locked</span>' : '<span class="tag g">active</span>'}</td>
        <td>${me ? '<span class="mut sm">you</span>' : `<button class="ghostbtn" data-a="code" data-id="${esc(m.id)}">Reset password</button> <button class="ghostbtn" data-a="mfa" data-id="${esc(m.id)}">Reset authenticator</button> <button class="ghostbtn" data-a="${m.disabled ? 'enable' : 'disable'}" data-id="${esc(m.id)}">${m.disabled ? 'Enable' : 'Disable'}</button>`}</td></tr>`;
    }).join('');
    v.innerHTML = head('Staff accounts', 'Reset a colleague’s password, clear a lost authenticator, or switch an account off. Every action is logged.', refreshBtn) + '<div id="out"></div>' +
      `<section class="panel"><div class="tw" style="max-height:none"><table><thead><tr><th>Person</th><th>Role</th><th>Authenticator</th><th>Status</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
    v.querySelector('#rf').onclick = () => staffView(v);
    v.querySelectorAll('[data-a]').forEach((b) => (b.onclick = async () => {
      const out = v.querySelector('#out'), id = b.dataset.id, who = r.staff.find((x) => x.id === id);
      try {
        if (b.dataset.a === 'code') {
          const c = await call('POST', `/staff/${id}/reset-code`, { json: {} });
          out.innerHTML = `<div class="codebig" aria-live="polite" style="margin-bottom:12px"><span class="mut sm">Reset code for ${esc(who.name)} · works once · valid until ${hms(c.expiresAt)}</span><b class="mono">${esc(c.code)}</b><span class="sm mut">Give it to them in person or by phone, not by email or chat. They use <b>Have a reset code from an administrator?</b> on the sign-in page.</span></div>`;
        } else if (b.dataset.a === 'mfa') {
          if (!arm(b, 'Click again to clear')) return;
          await call('POST', `/staff/${id}/reset-mfa`, { json: {} }); staffView(v);
        } else {
          const off = b.dataset.a === 'disable';
          if (off && !arm(b, 'Click again to disable')) return;
          await call('POST', `/staff/${id}/disable`, { json: { disabled: off } }); staffView(v);
        }
      } catch (x) { out.innerHTML = `<div class="err">${esc(x.message)}</div>`; }
    }));
  } catch (e) { v.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
}
