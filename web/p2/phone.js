// The demo phone: a lock screen, a home screen of everyday apps, and the four apps that work (PRUUF Verify,
// Wallet, Coralwind, Tamarind), each loaded in its own frame from the same site so they share the demo store.
// It looks like a modern phone without copying any maker's icons or logos.
import { db, sync } from './demo-store.js';
import { issuer, wallet, verifier, signedIn, resetAll, esc } from './env.js';
import { createMessages } from './messages.js';

const screen = document.getElementById('screen');
const root = new URL('../', location.href);
const g = (d, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${d}</svg>`;
const SHIELD = '<svg viewBox="0 0 26 28" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2 3 6v7c0 6 4.2 10.4 10 13 5.8-2.6 10-7 10-13V6z"/><path d="m8.5 13.5 3.2 3.2 6-6.4"/></svg>';
const now = () => new Date();
const hm = (d = now()) => `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}`;
const DAY = (d = now()) => d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

// ---------------------------------------------------------------- apps
const APPS = {
  calendar: { name: 'Calendar', bg: '#fff', native: calendarApp, icon: () => `<span class="cal"><small>${now().toLocaleDateString(undefined, { weekday: 'short' })}</small><b>${now().getDate()}</b></span>` },
  photos: { name: 'Gallery', bg: 'linear-gradient(160deg,#fde68a,#fb7185 55%,#7c3aed)', icon: () => g('<rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="9" cy="10" r="2"/><path d="m4 18 5-5 4 4 3-3 4 4"/>') },
  camera: { name: 'Camera', bg: 'linear-gradient(160deg,#d1d5db,#6b7280)', icon: () => g('<path d="M4 8h3l1.5-2.5h7L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>') },
  weather: { name: 'Weather', sbWhite: true, bg: 'linear-gradient(160deg,#38bdf8,#1d4ed8)', native: weatherApp, icon: () => g('<circle cx="9" cy="9" r="3.5"/><path d="M9 2.5v1.5M3.5 9H2M4.6 4.6l1 1M14 13a4 4 0 1 1 3 6.5H8a3 3 0 1 1 .8-5.9"/>') },
  clock: { name: 'Clock', sbWhite: true, bg: '#111', native: clockApp, icon: () => g('<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/>') },
  maps: { name: 'Maps', bg: 'linear-gradient(160deg,#86efac,#16a34a)', icon: () => g('<path d="M9 4 3 6.5v13L9 17l6 2.5 6-2.5v-13L15 6.5z"/><path d="M9 4v13M15 6.5v13"/>') },
  notes: { name: 'Notes', bg: 'linear-gradient(180deg,#fde047 28%,#fffbeb 28%)', native: notesApp, icon: () => g('<path d="M7 11h10M7 14.5h10M7 18h6"/>', 'style="color:#a16207"') },
  settings: { name: 'Settings', bg: 'linear-gradient(160deg,#9ca3af,#4b5563)', native: settingsApp, icon: () => g('<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>') },
  pruuf: { name: 'PRUUF', url: '', bg: 'linear-gradient(145deg,#e11d48,#7f0f22)', live: true, icon: () => `<i class="mk">${SHIELD}</i>` },
  wallet: { name: 'Wallet', url: 'wallet/', bg: 'linear-gradient(145deg,#1f2937,#030712)', live: true, icon: () => g('<rect x="3" y="6" width="18" height="13" rx="3"/><path d="M3 10h18"/><path d="M15 15h3"/>') },
  coralwind: { name: 'Coralwind', url: 'verify/?svc=coralwind', sbWhite: true, bg: 'linear-gradient(145deg,#14b8a6,#134e4a)', live: true, icon: () => g('<path d="M4 18c3-1 5-4 6-8M10 10c1 3 3 5 6 6M16 16c2-2 3-5 3-9M12 21v-9M6 21h12"/>') },
  tamarind: { name: 'Tamarind', url: 'verify/?svc=tamarind', sbWhite: true, bg: 'linear-gradient(145deg,#fb923c,#c2410c)', live: true, icon: () => g('<path d="M4.5 11a11 11 0 0 1 15 0M7.5 14.5a6.5 6.5 0 0 1 9 0"/><circle cx="12" cy="18" r="1.4"/>') },
  mail: { name: 'Mail', bg: 'linear-gradient(160deg,#60a5fa,#2563eb)', icon: () => g('<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="m4 7.5 8 6 8-6"/>') },
  files: { name: 'Files', bg: 'linear-gradient(160deg,#93c5fd,#3b82f6)', icon: () => g('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>') },
  calculator: { name: 'Calculator', bg: '#1f2937', icon: () => g('<rect x="5" y="3" width="14" height="18" rx="3"/><path d="M8 7h8M8.5 12h.01M12 12h.01M15.5 12h.01M8.5 16h.01M12 16h.01M15.5 16h.01"/>') },
  health: { name: 'Fitness', bg: 'linear-gradient(160deg,#f472b6,#db2777)', icon: () => g('<path d="M3 12h4l2-5 4 10 2-5h6"/>') },
  phone: { name: 'Phone', bg: 'linear-gradient(160deg,#4ade80,#15803d)', icon: () => g('<path d="M6.5 3.5h3l1.5 4-2 1.5a11 11 0 0 0 6 6l1.5-2 4 1.5v3a2 2 0 0 1-2 2A16 16 0 0 1 4.5 5.5a2 2 0 0 1 2-2z"/>') },
  messages: { name: 'Messages', bg: 'linear-gradient(160deg,#5eead4,#0d9488)', native: messagesApp, icon: () => g('<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4A2.5 2.5 0 0 1 4 13.5z"/>') },
  browser: { name: 'Browser', bg: 'linear-gradient(160deg,#a5b4fc,#4f46e5)', icon: () => g('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.5 3.5 5.5 3.5 8.5s-1 6-3.5 8.5c-2.5-2.5-3.5-5.5-3.5-8.5s1-6 3.5-8.5z"/>') },
  music: { name: 'Music', bg: 'linear-gradient(160deg,#fca5a5,#dc2626)', icon: () => g('<path d="M9 17V6l10-2v11"/><circle cx="7" cy="17" r="2.5"/><circle cx="17" cy="15" r="2.5"/>') },
};
const GRID = ['calendar', 'photos', 'camera', 'weather', 'clock', 'maps', 'notes', 'settings', 'pruuf', 'wallet', 'coralwind', 'tamarind', 'mail', 'files', 'calculator', 'health'];
const DOCK = ['phone', 'messages', 'browser', 'music'];
const badges = { messages: 0 };

// ---------------------------------------------------------------- sound and haptics
// A notification ping from the Web Audio API: no sound files. It plays after the first tap on the phone, as browsers require.
let actx = null;
let soundOn = true;
try { soundOn = localStorage.getItem('pruuf.phone.sound') !== 'off'; } catch { /* storage blocked */ }
function audio() {
  try { actx ??= new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); } catch { /* no audio */ }
  return actx;
}
function tone(freq, at, dur, vol = 0.12, type = 'sine', to = freq) {
  const c = audio();
  if (!c) return;
  const t = c.currentTime + at, o = c.createOscillator(), g = c.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t); if (to !== freq) o.frequency.exponentialRampToValueAtTime(to, t + dur);
  g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur + 0.05);
}
function sound(kind) {
  if (!soundOn) return;
  if (kind === 'ping') { tone(1318.5, 0, 0.45, 0.13); tone(3956, 0, 0.25, 0.025); tone(1760, 0.13, 0.7, 0.12); tone(5280, 0.13, 0.35, 0.02); } // two bright bell notes
  else if (kind === 'recv') { tone(1318.5, 0, 0.35, 0.09); tone(1568, 0.09, 0.45, 0.07); }
  else if (kind === 'send') tone(620, 0, 0.16, 0.08, 'sine', 980);
  else if (kind === 'tap') tone(900, 0, 0.04, 0.03, 'triangle');
}
function setSound(on) { soundOn = on; try { localStorage.setItem('pruuf.phone.sound', on ? 'on' : 'off'); } catch { /* storage blocked */ } const c = document.getElementById('snd'); if (c) c.checked = on; if (on) sound('ping'); }
function haptic() {
  try { navigator.vibrate?.([30, 40, 30]); } catch { /* no vibration */ }
  screen.classList.remove('buzz'); void screen.offsetWidth; screen.classList.add('buzz');
  const i = document.querySelector('.island'); i.classList.remove('ping'); void i.offsetWidth; i.classList.add('ping');
}
document.addEventListener('pointerdown', () => audio(), { once: true });

// ---------------------------------------------------------------- messages
let openThread = null;
const msgs = createMessages({
  sms: () => { sync(); return Object.values(db.sms); },
  sound,
  isCurrent: () => current === 'messages',
  onUnread: (n) => { badges.messages = n; paintBadge('messages'); },
  banner: (who, text, id) => notify('messages', who, text, () => { openThread = id; openApp('messages'); }),
});

// ---------------------------------------------------------------- frame of the screen
screen.innerHTML = `<div class="wall"></div>
  <div class="home" id="home"><div class="grid">${GRID.map(iconHtml).join('')}</div><div class="dots"><b></b><b class="off"></b></div><nav class="dock" aria-label="Dock">${DOCK.map(iconHtml).join('')}</nav></div>
  <div class="views" id="views"></div>
  <div class="lock" id="lock"></div>
  <div class="banner" id="banner" hidden></div>
  <div class="sb" id="sb"><span id="clk">${hm()}</span><span class="icons">${g('<path d="M4 18h2v-3H4zM9 18h2v-6H9zM14 18h2V9h-2zM19 18h2V6h-2z" fill="currentColor" stroke="none"/>')}${g('<path d="M2.5 9a14 14 0 0 1 19 0M5.5 12.3a9.5 9.5 0 0 1 13 0M8.6 15.5a5 5 0 0 1 6.8 0"/><circle cx="12" cy="19" r="1.2" fill="currentColor"/>')}<span class="bat"><i></i></span></span></div>
  <div class="island" aria-hidden="true"></div>
  <button class="hi" id="hi" aria-label="Go to the home screen"></button>`;
function iconHtml(id) {
  const a = APPS[id];
  return `<button class="ap" data-app="${id}" ${id === 'calendar' ? '' : `aria-label="${esc(a.name)}"`}><span class="ic" style="background:${a.bg}">${a.icon()}${badges[id] ? `<em>${badges[id]}</em>` : '<em hidden></em>'}</span><span class="nm">${esc(a.name)}</span></button>`;
}
screen.querySelectorAll('[data-app]').forEach((b) => (b.onclick = () => openApp(b.dataset.app, null, b)));
document.getElementById('hi').onclick = goHome;
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') goHome(); });
setInterval(() => { document.getElementById('clk').textContent = hm(); const lc = document.getElementById('lclk'); if (lc) lc.textContent = hm(); }, 5000);

// ---------------------------------------------------------------- open, switch, close
const views = document.getElementById('views');
const open = new Map(); // app id -> view element
let current = null;

/** Which app a link belongs to. */
function appFor(url) {
  const u = new URL(url, location.href);
  if (u.origin !== root.origin || !u.pathname.startsWith(root.pathname)) return 'external';
  const p = u.pathname.slice(root.pathname.length);
  if (p.startsWith('wallet')) return 'wallet';
  if (p.startsWith('verify')) {
    if (APPS[u.searchParams.get('svc')]) return u.searchParams.get('svc');
    const r = u.searchParams.get('request');
    return (r && verifier.get(r)?.key) || 'coralwind';
  }
  if (p.startsWith('admin') || p.startsWith('phone')) return 'external';
  return 'pruuf';
}
/** Apps call this (through env.js go) to hand a link to another app. */
window.phoneOpen = (url) => {
  const id = appFor(url);
  if (id === 'external') return window.open(url, '_blank', 'noopener');
  openApp(id, url);
};

function originFrom(el) {
  const s = screen.getBoundingClientRect(), r = (el ?? screen.querySelector(`.home [data-app="${current}"]`))?.getBoundingClientRect();
  return r ? `${(r.left + r.width / 2 - s.left) / (s.width / screen.offsetWidth)}px ${(r.top + r.height / 2 - s.top) / (s.height / screen.offsetHeight)}px` : '50% 50%';
}

function openApp(id, url, fromEl) {
  const a = APPS[id];
  if (!a) return;
  let v = open.get(id);
  if (!v) {
    v = document.createElement('section');
    v.className = 'av';
    v.setAttribute('aria-label', a.name);
    v.dataset.app = id;
    views.appendChild(v);
    open.set(id, v);
    if (a.url !== undefined) {
      const f = document.createElement('iframe');
      f.title = a.name;
      f.addEventListener('load', () => hook(f, id));
      v.appendChild(f);
      f.src = new URL(url ?? a.url, root).href;
    } else (a.native ?? placeholder)(v, id);
  } else if (a.url !== undefined) {
    const f = v.querySelector('iframe');
    const want = url ? new URL(url, root).href : null;
    try { f.contentWindow.dispatchEvent(new Event('phone:show')); } catch { /* frame not ready */ }
    // From the home screen, a wallet left on an old request goes back to its own front page.
    if (want && f.contentWindow.location.href !== want) f.src = want;
    else if (!want && id === 'wallet' && f.contentWindow.location.search) f.src = new URL(a.url, root).href;
  } else (a.native ?? placeholder)(v, id);
  const prev = current && open.get(current);
  if (prev && prev !== v) prev.classList.remove('on', 'top');
  v.style.transformOrigin = originFrom(fromEl);
  v.classList.add('top');
  requestAnimationFrame(() => v.classList.add('on'));
  current = id;
  screen.classList.add('inapp');
  screen.classList.toggle('dark-sb', !a.sbWhite);
}
function goHome() {
  if (!current) return;
  const v = open.get(current);
  v.style.transformOrigin = originFrom();
  v.classList.remove('on');
  setTimeout(() => v.classList.remove('top'), 380);
  current = null;
  screen.classList.remove('inapp', 'dark-sb');
}

/** Inside an app frame, a link to another app switches apps, as on a real phone. */
function hook(f, id) {
  let d;
  try { d = f.contentDocument; } catch { return; }
  if (!d) return;
  // The phone shows the text message itself, so the app's own development banner is hidden (still tappable from the phone).
  if (id === 'pruuf' && !d.getElementById('phone-style')) d.head.insertAdjacentHTML('beforeend', '<style id="phone-style">.sms{opacity:0;pointer-events:none}</style>');
  d.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href]');
    if (!a || a.target === '_blank') return;
    const to = appFor(a.href);
    if (to === id) return;
    e.preventDefault();
    window.phoneOpen(a.href);
  }, true);
}

function placeholder(v, id) {
  v.innerHTML = `<div class="nat center"><span class="ic big" style="background:${APPS[id].bg}">${APPS[id].icon()}</span><h2>${esc(APPS[id].name)}</h2><p>This app is here to make the phone feel real. In this demo, PRUUF, Wallet, Coralwind and Tamarind work.</p></div>`;
}

// ---------------------------------------------------------------- native apps
function messagesApp(v) { msgs.mount(v, openThread); openThread = null; }
function notesApp(v) {
  v.innerHTML = `<div class="nat notes"><h1>Notes</h1><article><h2>PRUUF demo, what to tap</h2><ol>
    <li>Open <b>PRUUF</b>, agree, enter any 868 number. The code arrives in Messages.</li><li>Make a passkey, pick National ID, use the sample pictures.</li>
    <li>When you’re verified, tap <b>Add to my PRUUF Wallet</b>.</li><li>Open <b>Wallet</b>: your ID card shows your name and only the last 4 digits.</li>
    <li>Open <b>Coralwind</b>, open an account with your wallet. Then <b>Tamarind</b>.</li><li>Suspend yourself in the staff console and try Coralwind again.</li></ol>
    <p class="sm">Everything on this phone is simulated.</p></article></div>`;
}
function weatherApp(v) {
  v.innerHTML = `<div class="nat wx"><p>Port of Spain</p><b>31°</b><p>Partly cloudy · H 32° L 24°</p><small>Sample forecast, not live</small></div>`;
}
function clockApp(v) {
  v.innerHTML = `<div class="nat wx dark"><p>Port of Spain</p><b id="bigclk">${hm()}</b><p>${esc(DAY())}</p></div>`;
}
function calendarApp(v) {
  v.innerHTML = `<div class="nat"><h1>${now().toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}</h1><ul class="events"><li><time>10:00</time><span><b>Team stand-up</b><small>Video call</small></span></li><li class="hot"><time>15:30</time><span><b>PRUUF stakeholder demo</b><small>Board room</small></span></li><li><time>18:00</time><span><b>Gym</b><small>Maybe</small></span></li></ul></div>`;
}
function settingsApp(v) {
  v.innerHTML = `<div class="nat"><h1>Settings</h1><ul class="set"><li><span>About this phone</span><small>A simulated device for the PRUUF demo</small></li>
    <li><button id="snd2">Notification sound: ${soundOn ? 'On' : 'Off'}</button></li><li><button id="tn">Send a test notification</button></li>
    <li><button id="r2">Reset Phase 2 (wallet and services)</button></li><li><button id="r1" class="bad">Erase all demo data, Phase 1 too</button></li></ul><p class="sm center" id="sm"></p></div>`;
  v.querySelector('#snd2').onclick = (e) => { setSound(!soundOn); e.currentTarget.textContent = `Notification sound: ${soundOn ? 'On' : 'Off'}`; };
  v.querySelector('#tn').onclick = () => { goHome(); setTimeout(() => notify('messages', 'Kez', 'Doubles by the savannah Saturday? 😄', () => { openThread = 'kez'; openApp('messages'); }), 500); };
  v.querySelector('#r2').onclick = async () => { await resetAll(); location.reload(); };
  const r1 = v.querySelector('#r1');
  r1.onclick = async () => {
    if (!r1.dataset.sure) { r1.dataset.sure = '1'; r1.textContent = 'Tap again to erase everything'; return; }
    for (const k of Object.keys(localStorage)) if (k.startsWith('pruuf.')) localStorage.removeItem(k);
    sessionStorage.clear();
    await resetAll();
    location.reload();
  };
}

// ---------------------------------------------------------------- lock screen
function lockScreen() {
  const l = document.getElementById('lock');
  l.innerHTML = `<div class="lk">${g('<rect x="6" y="11" width="12" height="9" rx="2"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/>')}<p>${esc(DAY())}</p><b id="lclk">${hm()}</b></div>
    <div class="lnote"><span class="ic sm" style="background:${APPS.pruuf.bg}">${APPS.pruuf.icon()}</span><span><b>PRUUF Verify</b><small>Verify once, then use your ID anywhere that accepts PRUUF.</small></span><time>now</time></div>
    <p class="swipe">Tap to unlock</p>`;
  l.onclick = () => { l.classList.add('gone'); screen.classList.remove('locked'); setTimeout(() => (l.hidden = true), 450); };
  screen.classList.add('locked');
}
lockScreen();

// ---------------------------------------------------------------- notifications
let bannerTimer;
/** A banner that drops from the top with a ping, a buzz and the island swelling. Tapping it opens what it is about. */
function notify(app, title, text, onTap) {
  const b = document.getElementById('banner');
  b.innerHTML = `<button><span class="ic sm" style="background:${APPS[app].bg}">${APPS[app].icon()}</span><span><b>${esc(title)}</b><small>${esc(text)}</small></span><time>now</time></button>`;
  b.hidden = false;
  b.classList.remove('in'); void b.offsetWidth; b.classList.add('in');
  sound('ping');
  haptic();
  b.querySelector('button').onclick = () => { b.hidden = true; (onTap ?? (() => openApp(app)))(); };
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => (b.hidden = true), 6000);
}
/** Tapping a code while PRUUF is open fills it in, as phones do with codes from text messages. Otherwise it opens the thread. */
async function smsTap() {
  if (current === 'pruuf') {
    for (let i = 0; i < 30; i++) {
      const el = open.get('pruuf')?.querySelector('iframe')?.contentDocument?.querySelector('.sms');
      if (el) return el.click();
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  openThread = 'pruuf';
  openApp('messages');
}
function paintBadge(id) {
  const em = screen.querySelector(`.home [data-app="${id}"] em`);
  if (!em) return;
  em.hidden = !badges[id];
  em.textContent = badges[id] || '';
}
let smsSeen = Date.now(), lastState = null, warned = new Set();
setInterval(async () => {
  sync();
  for (const m of Object.values(db.sms)) if (m.at > smsSeen) {
    smsSeen = m.at;
    if (msgs.isShowing('pruuf')) sound('recv');
    else notify('messages', 'PRUUF', m.body.split('\n')[0] + (current === 'pruuf' ? ' Tap to fill it in.' : ''), smsTap);
  }
  msgs.refresh();
  const uid = signedIn();
  const st = uid ? db.users[uid]?.verification?.state : null;
  if (st !== lastState && st === 'VERIFIED' && lastState) notify('pruuf', 'PRUUF Verify', 'You’re verified. Add your PRUUF ID to Wallet.', () => openApp('wallet', 'wallet/?add=1'));
  lastState = st;
}, 1000);
setInterval(async () => {
  try {
    const c = await wallet.open();
    if (!c) return;
    const s = issuer.status(c.credentialStatus.revocationNonce);
    const k = c.credentialStatus.revocationNonce;
    if (s.revoked && s.reason !== 'replaced' && !warned.has(k)) { warned.add(k); notify('wallet', 'Wallet', 'PRUUF withdrew your Verified ID. Services will no longer accept it.'); }
    if (!s.revoked) warned.delete(k);
  } catch { /* wallet locked or empty */ }
}, 2500);

// ---------------------------------------------------------------- size: a phone on a desk, or full screen on a real phone
function fit() {
  const small = innerWidth < 520;
  document.body.classList.toggle('full', small);
  const s = small ? 1 : Math.min(1, (innerHeight - 32) / 868, (innerWidth - 32) / 414);
  document.getElementById('fit').style.setProperty('--s', s);
}
addEventListener('resize', fit);
fit();

const sndBox = document.getElementById('snd');
if (sndBox) { sndBox.checked = soundOn; sndBox.onchange = () => setSound(sndBox.checked); }
