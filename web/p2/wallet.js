// The demo Wallet app. Works on its own page and inside the demo phone (phone/). A service sends people here
// with ?request=<id>; the wallet shows a consent sheet over the cards and sends the answer back.
// Cards behave like a phone wallet: tap one to bring it forward, tap it again to flip it over.
import { VERIFIERS, sha256 } from './core.js';
import { issuer, wallet, verifier, assurance, signedIn, log, box, resetAll, esc, fmtDate, logPanel, go, inPhone } from './env.js';

const $ = document.getElementById('app');
const params = new URLSearchParams(location.search);
const requestId = params.get('request');
const LEVELS = { 1: 'Assisted', 2: 'Standard', 3: 'Enhanced' };
const DOCS = { national_id: 'National ID', permit: 'Driver’s permit', passport: 'Passport' };
const MARK = '<svg viewBox="0 0 26 28" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2 3 6v7c0 6 4.2 10.4 10 13 5.8-2.6 10-7 10-13V6z"/><path d="m8.5 13.5 3.2 3.2 6-6.4"/></svg>';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (did) => (did ? `${did.slice(0, 22)}…${did.slice(-6)}` : '—');
const masked = (last4) => (last4 ? `•••• •••• ${last4}` : '•••• •••• ••••');
const buzz = (n = 8) => { try { navigator.vibrate?.(n); } catch { /* no vibration */ } };

let mode = 'home'; // home | sheet | consent: the live refresh only repaints the home screen
let sel = null; // which card is in front
let dealt = false; // the cards fan in once, on first paint
let lastSig = '';
let busy = false;

// Two everyday passes, so the wallet looks lived in. Invented, and they do nothing outside this wallet.
const passes = () => ({ trips: 12, stamps: 7, ...box('passes').get() });
const setPasses = (p) => box('passes').set({ ...passes(), ...p });

function frame(body) {
  $.innerHTML = `<div class="wal"><header class="wal-head"><h1 tabindex="-1">Wallet</h1><span class="pill">demo</span><button class="plus" id="plus" aria-label="Add to Wallet"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button></header>
    <main class="wal-body">${body}<div id="err"></div></main><div class="toast" id="toast" role="status" aria-live="polite"></div></div>`;
}
const error = (e) => { const el = document.getElementById('err'); if (el) el.innerHTML = `<div class="err" role="alert">${esc(e.message)}</div>`; };
const on = (id, fn) => document.getElementById(id)?.addEventListener('click', async (ev) => {
  const b = ev.currentTarget; b.disabled = true;
  try { await fn(); } catch (e) { error(e); b.disabled = false; }
});
let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 2400);
}

/** Stands in for the phone's own lock (face, fingerprint or code). Nothing real is checked. */
async function unlock(label = 'Confirm it’s you') {
  const o = document.createElement('div');
  o.className = 'unlock';
  o.setAttribute('role', 'status');
  o.innerHTML = `<div class="ring"><svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M8 16V11a3 3 0 0 1 3-3h5M32 8h5a3 3 0 0 1 3 3v5M40 32v5a3 3 0 0 1-3 3h-5M16 40h-5a3 3 0 0 1-3-3v-5"/><path d="M18 19v3M30 19v3M24 19v8h-2M19 32c3 2.4 7 2.4 10 0" class="face"/><path d="m15 25 6 6 12-13" class="tick"/></svg></div><b>${esc(label)}</b><small>Device lock · simulated</small>`;
  ($.querySelector('.wal') ?? $).appendChild(o);
  await sleep(950);
  o.classList.add('ok');
  buzz(12);
  await sleep(550);
  o.remove();
}
/** A short green "done" moment, like a transit pass being tapped. */
async function done(label, sub) {
  const o = document.createElement('div');
  o.className = 'unlock ok';
  o.setAttribute('role', 'status');
  o.innerHTML = `<div class="ring"><svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="m13 25 8 8 15-17" class="tick"/></svg></div><b>${esc(label)}</b><small>${esc(sub)}</small>`;
  ($.querySelector('.wal') ?? $).appendChild(o);
  buzz([10, 40, 10]);
  await sleep(1300);
  o.remove();
}

/** A pattern that looks like a QR code. It encodes nothing and cannot be scanned. */
async function fakeQr(seed) {
  const h = await sha256(seed + 'qr');
  const bits = [...h].flatMap((ch) => { const n = ch.charCodeAt(0); return [n & 1, n & 2, n & 4, n & 8, n & 16, n & 32].map(Boolean); });
  const N = 25, finder = (x, y) => [[0, 0], [N - 7, 0], [0, N - 7]].some(([a, b]) => x >= a && x < a + 7 && y >= b && y < b + 7);
  let r = '';
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    if (finder(x, y)) continue;
    if (bits[(y * N + x) % bits.length] !== bits[(x * 7 + y * 3) % bits.length]) r += `<rect x="${x}" y="${y}" width="1" height="1"/>`;
  }
  const eye = (a, b) => `<rect x="${a + 0.5}" y="${b + 0.5}" width="6" height="6" fill="none" stroke="currentColor"/><rect x="${a + 2}" y="${b + 2}" width="3" height="3"/>`;
  return `<svg viewBox="-2 -2 29 29" class="qr" role="img" aria-label="Sample code, not scannable">${r}${eye(0, 0)}${eye(N - 7, 0)}${eye(0, N - 7)}</svg>`;
}
const bars = (seed) => `<svg viewBox="0 0 120 34" class="bars" role="img" aria-label="Sample barcode, not scannable" preserveAspectRatio="none">${[...String(seed)].map((c, i) => { const w = 1 + (c.charCodeAt(0) % 3); return `<rect x="${i * 4.6}" y="0" width="${w}" height="34"/>`; }).join('')}</svg>`;

function idFront(s, { dead = '' } = {}) {
  return `<article class="idcard ${dead ? 'dead' : ''}" aria-label="PRUUF Verified ID">
    <div class="ic-water" aria-hidden="true">DEMO</div>
    <div class="ic-top"><span class="ic-brand"><i>${MARK}</i>PRUUF</span><span class="ic-demo">DEMO</span></div>
    <div class="ic-title">Verified ID</div>
    <div class="ic-name">${esc(s.fullName || 'Verified person')}</div>
    <div class="ic-row">
      <div><small>${esc(DOCS[s.documentType] ?? 'Document')}</small><b class="mono">${esc(masked(s.documentNumberLast4))}</b></div>
      <div><small>Level</small><b>${esc(LEVELS[s.assuranceLevel] ?? '—')}</b></div>
    </div>
    <div class="ic-foot"><span class="ic-ok">${dead ? esc(dead) : '✓ Verified by PRUUF'}</span><span class="ic-pid">Privado ID · simulated</span></div>
  </article>`;
}
// The preview used on the "Add to Wallet" sheet.
const idCard = (s, o) => `<div class="solo">${idFront(s, o)}</div>`;

/** Every card is a front and a back. The first line of each front shows when the card is tucked behind. */
function face(id, front, back, { noflip = false } = {}) {
  return `<div class="wc" data-id="${id}" ${noflip ? 'data-noflip="1"' : ''} role="button" tabindex="0"><div class="flipper"><div class="cs sf">${front}</div><div class="cs sb2" aria-hidden="true">${back}</div></div></div>`;
}

function layout(deck, animate = true) {
  const cards = [...deck.children];
  const W = deck.clientWidth || ($.clientWidth - 32) || 340;
  const H = Math.round(W / 1.586);
  const P = Math.max(46, Math.min(60, Math.round(W * 0.17)));
  deck.style.setProperty('--H', `${H}px`);
  if (!animate) deck.classList.add('still');
  const others = cards.filter((c) => c.dataset.id !== sel);
  others.forEach((c, i) => { c.style.top = `${i * P}px`; c.style.zIndex = i + 1; c.classList.remove('sel', 'flip'); c.setAttribute('aria-pressed', 'false'); });
  const s = cards.find((c) => c.dataset.id === sel);
  if (s) { s.style.top = `${others.length * P}px`; s.style.zIndex = 20; s.classList.add('sel'); s.setAttribute('aria-pressed', 'true'); }
  deck.style.height = `${others.length * P + H}px`;
  if (!animate) requestAnimationFrame(() => requestAnimationFrame(() => deck.classList.remove('still')));
}

async function home({ arrive = false } = {}) {
  mode = 'home';
  const c = await wallet.open();
  const me = signedIn();
  const a = me ? assurance(me) : null;
  const ready = !!a?.verified;
  const p = passes();
  const st = c ? issuer.status(c.credentialStatus.revocationNonce) : null;
  const expired = c ? Date.parse(c.expirationDate) <= Date.now() : false;
  const dead = st?.revoked ? 'Withdrawn by PRUUF' : expired ? 'Expired' : '';
  const s = c?.credentialSubject;
  const h = c ? await wallet.holder() : null;
  const idBack = c ? `<div class="idback"><div class="qrwrap">${await fakeQr(c.id)}</div><span>Sample code · not scannable</span><b>Privado ID · simulated</b></div>` : '';
  const month = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0);

  const cards = [
    face('bus', `<div class="cf p-bus"><div class="cf-top"><b>Island Bus Pass</b><span>Monthly</span></div><div class="cf-mid"><small>Trips left</small><b>${p.trips}</b></div></div>`,
      `<div class="cf p-bus rev"><div class="barwrap">${bars('ISLANDBUS' + p.trips)}</div><span>Sample barcode · not scannable</span></div>`),
    face('cafe', `<div class="cf p-cafe"><div class="cf-top"><b>Pepperpot Café</b><span>${p.stamps} of 10</span></div><div class="cf-mid"><small>Stamps</small><b>${'●'.repeat(Math.min(p.stamps, 10))}<i>${'○'.repeat(Math.max(0, 10 - p.stamps))}</i></b></div></div>`,
      `<div class="cf p-cafe rev"><b>Every 10th coffee is on us</b><span>Invented for the demo. One stamp per drink.</span></div>`),
    c
      ? face('id', idFront(s, { dead }), idBack)
      : face('id', `<div class="idcard empty"><b>${ready ? 'Add your PRUUF Verified ID' : 'No PRUUF ID yet'}</b><span>${ready ? 'You were verified. Tap to add it.' : 'Tap to see how to get one.'}</span></div>`, '', { noflip: true }),
  ];
  const first = !sel || !['bus', 'cafe', 'id'].includes(sel);
  if (first || arrive) sel = 'id';

  frame(`<div class="deck ${dealt ? '' : 'deal'}" id="deck" role="group" aria-label="Your cards">${cards.join('')}</div><section class="detail" id="detail" aria-live="polite"></section>`);
  const deck = document.getElementById('deck');
  layout(deck, false);
  deck.querySelectorAll('.wc').forEach((el, i) => el.style.setProperty('--i', i)); // each card is named by its own visible text

  if (arrive) deck.querySelector('[data-id="id"]').classList.add('arrive');
  dealt = true;

  const ctx = { c, s, st, dead, expired, ready, me, a, h, month, p };
  const showDetail = (id, anim = true) => {
    const d = document.getElementById('detail');
    d.innerHTML = detailHtml(id, ctx);
    d.classList.remove('in'); if (anim) { void d.offsetWidth; d.classList.add('in'); }
  };
  showDetail(sel, false);
  document.getElementById('detail').classList.add('in');

  const choose = (el) => {
    const id = el.dataset.id;
    if (id === sel) {
      if (el.dataset.noflip) return;
      el.classList.toggle('flip');
      buzz(6);
      return;
    }
    sel = id;
    layout(deck);
    showDetail(id);
    buzz(6);
  };
  deck.addEventListener('click', (e) => { const el = e.target.closest('.wc'); if (el) choose(el); });
  deck.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.classList?.contains('wc')) { e.preventDefault(); choose(e.target); } });

  document.getElementById('plus').onclick = () => {
    if (c) { sel = 'id'; layout(deck); showDetail('id'); toast('Your PRUUF ID is already in Wallet'); return; }
    sel = 'id'; layout(deck); showDetail('id');
    ready ? addSheet(me, a) : toast('Verify with PRUUF first, then add it here');
  };
  document.getElementById('detail').addEventListener('click', (e) => detailAction(e, ctx));
  lastSig = await sig();
  return ctx;
}

function detailHtml(id, x) {
  const { c, s, dead, a, h, ready, month, p } = x;
  if (id === 'bus') {
    return `<section class="wal-card"><dl class="rows"><div><dt>Pass</dt><dd>Monthly · Port of Spain</dd></div><div><dt>Trips left</dt><dd>${p.trips}</dd></div><div><dt>Valid until</dt><dd>${fmtDate(month)}</dd></div></dl></section>
      <button class="btn" data-do="board" ${p.trips ? '' : 'disabled'}>${p.trips ? 'Tap to board' : 'No trips left'}</button>
      <p class="sm mut center">An invented pass, here only so the wallet looks lived in. It works inside this demo and nowhere else.</p>`;
  }
  if (id === 'cafe') {
    const full = p.stamps >= 10;
    return `<section class="wal-card"><div class="stamps" aria-label="${p.stamps} of 10 stamps">${Array.from({ length: 10 }, (_, i) => `<span class="${i < p.stamps ? 'on' : ''} ${i === p.stamps - 1 && x.justStamped ? 'pop' : ''}">${i < p.stamps ? '☕' : ''}</span>`).join('')}</div>
      <p class="center">${full ? '<b>Free coffee ready!</b> Show this to the barista.' : `${10 - p.stamps} more for a free coffee.`}</p></section>
      ${full ? '<button class="btn" data-do="redeem">Redeem free coffee</button>' : '<button class="btn" data-do="stamp">Add a stamp</button>'}
      <p class="sm mut center">An invented loyalty card for the demo.</p>`;
  }
  // the PRUUF ID
  if (!c) {
    return ready
      ? `<section class="wal-card center"><h2>Add your PRUUF Verified ID</h2><p class="mut">You are verified. Keep a reusable ID here, then use it at Coralwind, Tamarind and other services without starting again.</p></section>
         <button class="btn" data-do="add">Add PRUUF ID</button>`
      : `<section class="wal-card center"><h2>Verify with PRUUF first</h2><p class="mut">Once PRUUF has checked your ID, you can add a reusable copy here. Come back when you’re verified, it will be waiting.</p></section>
         <button class="btn" data-do="verify">Verify with PRUUF</button>`;
  }
  return `${dead ? `<p class="note">${x.st.revoked ? `PRUUF withdrew this ID (${esc(x.st.reason)}). Services will refuse it.` : 'This ID has expired.'} Verify again in the PRUUF app for a new one.</p>` : ''}
    <section class="wal-card"><p class="hint center">Tap the card to flip it over</p>
      <dl class="rows">
        <div><dt>Status</dt><dd class="${dead ? 'bad' : 'good'}">${dead || 'Valid'}</dd></div>
        <div><dt>Name</dt><dd>${esc(s.fullName || 'Not captured')}</dd></div>
        <div><dt>${esc(DOCS[s.documentType] ?? 'Document')} number</dt><dd class="mono">${esc(masked(s.documentNumberLast4))}</dd></div>
        <div><dt>Level</dt><dd>${esc(LEVELS[s.assuranceLevel] ?? '—')}</dd></div>
        <div><dt>Verified</dt><dd>${fmtDate(s.verifiedAt)}</dd></div>
        <div><dt>Valid until</dt><dd>${fmtDate(c.expirationDate)}</dd></div>
        <div><dt>Issued by</dt><dd>PRUUF Verify <span class="mono sm mut">${esc(short(c.issuer))}</span></dd></div>
        <div><dt>Held by</dt><dd>This phone <span class="mono sm mut">${esc(short(h.did))}</span></dd></div>
        <div><dt>Format</dt><dd>Privado ID style credential · simulated</dd></div>
      </dl>
      <p class="sm mut">The full ID number is not stored here. Services that ask get a yes or no, never this card.</p></section>
    ${inPhone() ? '<p class="note">To use it, open Coralwind or Tamarind on the home screen.</p>' : '<a class="btn" href="../verify/">Use it at a service</a>'}
    ${dead && a?.verified ? '<button class="btn" data-do="again">Get a new PRUUF ID</button>' : ''}
    <details class="proto"><summary>Everything stored in this credential</summary><pre tabindex="0">${esc(JSON.stringify(c, null, 2))}</pre></details>
    <details class="proto"><summary>Try to break it (for the demo)</summary>
      <p class="sm mut">Change the stored level without PRUUF's signature, then try to use it.</p><button class="btn ghost" data-do="tamper">Alter my credential</button>
      <p class="sm mut">Clear the wallet, issuer and services. Your Phase 1 record stays.</p><button class="btn ghost" data-do="reset">Reset the Phase 2 demo</button></details>
    ${logPanel()}
    <button class="btn ghost danger" data-do="remove">Remove from Wallet</button>`;
}

async function detailAction(e, x) {
  const b = e.target.closest('[data-do]');
  if (!b) return;
  const act = b.dataset.do;
  const again = () => home();
  try {
    if (act === 'verify') return go('../');
    if (act === 'add') { b.disabled = true; return await addSheet(x.me, x.a); }
    if (act === 'again') { wallet.remove(); return await addSheet(x.me, x.a); }
    if (act === 'tamper') { await wallet.tamper(); await again(); return toast('Credential altered. A service will refuse it.'); }
    if (act === 'reset') { await resetAll(); sel = 'id'; return await again(); }
    if (act === 'remove') { wallet.remove(); sel = 'id'; return await again(); }
    if (act === 'board') {
      b.disabled = true;
      await done('Have a good trip', `Route 12 · ${new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`);
      setPasses({ trips: Math.max(0, passes().trips - 1) });
      return await again();
    }
    if (act === 'stamp') {
      setPasses({ stamps: Math.min(10, passes().stamps + 1) });
      const ctx = await again();
      const d = document.getElementById('detail');
      d.innerHTML = detailHtml('cafe', { ...ctx, justStamped: true });
      return;
    }
    if (act === 'redeem') { await done('Enjoy your coffee', 'Free coffee redeemed'); setPasses({ stamps: 0 }); return await again(); }
  } catch (err) { error(err); b.disabled = false; }
}

// ---------------------------------------------------------------- sheets over the wallet
function mountSheet(html) {
  const wal = $.querySelector('.wal');
  const bg = document.createElement('div');
  bg.className = 'sheet-bg';
  const sh = document.createElement('section');
  sh.className = 'wsheet';
  sh.setAttribute('role', 'dialog');
  sh.setAttribute('aria-modal', 'true');
  sh.setAttribute('aria-labelledby', 'sh');
  sh.innerHTML = `<div class="grab"></div>${html}`;
  wal.append(bg, sh);
  sh.querySelector('#sh')?.focus({ preventScroll: true });
  const close = async () => {
    sh.classList.add('out'); bg.classList.add('out');
    await sleep(260);
    sh.remove(); bg.remove();
  };
  return { sh, close };
}

async function addSheet(me, a) {
  mode = 'sheet';
  if (!document.getElementById('deck')) await home();
  mode = 'sheet';
  const preview = { fullName: a.identity?.fullName, documentType: a.identity?.documentType, documentNumberLast4: a.identity?.documentLast4, assuranceLevel: { assisted: 1, standard: 2, enhanced: 3 }[a.assuranceLevel] };
  const { sh, close } = mountSheet(`<h2 id="sh" tabindex="-1">Add to Wallet</h2>${idCard(preview)}
    <ul class="share-list"><li class="yes">Your name, ID type and the last 4 digits, so you can tell it’s yours</li><li class="yes">Your level, when you were verified and until when</li><li class="no">Not stored: the full ID number, your photos, phone number or birth date</li><li class="yes">Kept encrypted on this phone only</li></ul>
    <div id="err2"></div><button class="btn" id="ok">Add</button><button class="btn ghost" id="cancel">Cancel</button>`);
  const fail = (e) => { sh.querySelector('#err2').innerHTML = `<div class="err" role="alert">${esc(e.message)}</div>`; sh.querySelector('#ok').disabled = false; };
  sh.querySelector('#cancel').onclick = async () => { await close(); await home(); };
  sh.querySelector('#ok').onclick = async (ev) => {
    ev.currentTarget.disabled = true;
    try {
      await unlock('Add PRUUF ID');
      const h = await wallet.holder();
      const offer = await issuer.createOffer(me, h.did);
      log.add('PRUUF', 'Wallet', 'credential offer', offer);
      const { request, response } = await wallet.accept(offer, issuer);
      log.add('Wallet', 'PRUUF', 'fetch request, signed by the wallet', request);
      log.add('PRUUF', 'Wallet', 'the signed credential', response);
      await close();
      sel = 'id';
      await home({ arrive: true });
      toast('PRUUF ID added to Wallet');
    } catch (e) { fail(e); }
  };
}

async function consent() {
  mode = 'consent';
  const r = verifier.get(requestId);
  const backTo = (extra = '') => go(`../verify/?request=${encodeURIComponent(requestId)}${extra}`);
  if (!r || r.answeredAt || Date.now() > r.expiresAt) { history.replaceState(null, '', './'); return home(); }
  const v = VERIFIERS[r.key];
  sel = 'id';
  await home();
  mode = 'consent';
  const c = await wallet.open();
  const { sh, close } = mountSheet(`<div class="sv-icon" style="background:${esc(v.color)}" aria-hidden="true">${esc(v.name[0])}</div>
    <h2 id="sh" tabindex="-1">${esc(v.name)} wants to check your PRUUF ID</h2><p class="mut sm center">To ${esc(v.what)}.</p>
    ${c ? `<ul class="share-list"><li class="yes">They learn: you hold a PRUUF Verified ID at ${esc(LEVELS[v.minLevel])} level or higher</li><li class="yes">An ID for you that only ${esc(v.name)} gets</li><li class="no">Not shared: your name, ID number, photos or phone</li></ul>
      <button class="btn" id="share">Share</button><button class="btn ghost" id="decline">Don’t share</button>`
      : '<p class="note">Add your PRUUF ID to Wallet first.</p><button class="btn ghost" id="decline">Not now</button>'}`);
  sh.querySelector('#decline').onclick = async () => { history.replaceState(null, '', './'); backTo('&declined=1'); await close(); await home(); };
  sh.querySelector('#share')?.addEventListener('click', async (ev) => {
    ev.currentTarget.disabled = true;
    await unlock('Share with ' + v.name);
    try {
      const answer = await wallet.present(r.request, issuer);
      log.add('Wallet', v.name, 'proof response (simulated proof)', answer.response);
      box('outbox').set({ requestId, answer });
    } catch (e) {
      box('outbox').set({ requestId, refused: { code: e.code, message: e.message } });
    }
    history.replaceState(null, '', './');
    backTo();
    await close();
    if (inPhone()) await home();
  });
}

// ---------------------------------------------------------------- stay current
// The phone keeps this app open in the background, so what it shows must follow the rest of the demo: verified in
// PRUUF a moment ago, ID withdrawn by staff, wallet reset in Settings. Nothing needs a manual refresh.
async function sig() {
  try {
    const me = signedIn();
    const a = me ? assurance(me) : null;
    const c = await wallet.open().catch(() => null);
    const st = c ? issuer.status(c.credentialStatus.revocationNonce) : null;
    return [me, a?.verified, a?.assuranceLevel, c?.id, st?.revoked, c ? Date.parse(c.expirationDate) <= Date.now() : ''].join('|');
  } catch { return ''; }
}
async function refresh(reason) {
  if (mode !== 'home' || busy || !document.getElementById('deck')) return;
  busy = true;
  try {
    const now = await sig();
    if (now === lastSig && reason !== 'show') return;
    const hadId = lastSig.split('|')[3];
    const hasId = now.split('|')[3];
    await home({ arrive: !hadId && !!hasId });
  } finally { busy = false; }
}
setInterval(() => refresh('tick'), 1000);
addEventListener('phone:show', () => refresh('show'));
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh('show'); });
addEventListener('storage', () => refresh('tick'));

(async () => {
  try {
    if (requestId) return await consent();
    const ctx = await home();
    // The phone's "You're verified" notification opens the wallet with ?add=1.
    if (params.get('add')) {
      history.replaceState(null, '', './');
      if (ctx?.ready && !ctx.c) { await sleep(450); await addSheet(ctx.me, ctx.a); }
    }
  } catch (e) { frame(`<p class="err">${esc(e.message)}</p>`); }
})();
