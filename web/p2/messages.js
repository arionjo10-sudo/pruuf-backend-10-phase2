// The demo phone's Messages app: a thread list with search and unread dots, conversations with bubbles, day
// separators, a typing indicator and delivered/read receipts, replies from the pretend contacts, and a new-message
// screen. The PRUUF thread is real in the demo: it shows the verification codes that Phase 1 "sent".
// Everything here is local to this browser. Nothing is sent anywhere.
import { esc } from './env.js';

const KEY = 'pruuf.phone.msgs.v1';
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; } };
const persist = (s) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage blocked */ } };
const H = 3600e3, D = 24 * H;

function seed() {
  const n = Date.now();
  return {
    threads: {
      mum: { who: 'Mummy', kind: 'contact', read: n, msgs: [
        { f: 'them', t: 'You reach yet?', at: n - 3.2 * H },
        { f: 'me', t: 'Almost. Traffic by the Croisee', at: n - 3.1 * H, st: 'Read' },
        { f: 'them', t: 'Call me when you reach home. And eat something 🙏', at: n - 2 * H }] },
      kez: { who: 'Kez', kind: 'contact', read: n - 2 * D, msgs: [
        { f: 'them', t: 'Doubles by the savannah Saturday?', at: n - 2 * D },
        { f: 'me', t: 'Yes! Extra pepper this time', at: n - 2 * D + 5 * 60e3, st: 'Read' }] },
      bank: { who: 'Coralwind Bank', kind: 'service', read: n - D, msgs: [{ f: 'them', t: 'Your monthly statement is ready in the app.', at: n - D }] },
      bus: { who: 'Island Bus Co', kind: 'service', read: n - 3 * D, msgs: [{ f: 'them', t: 'Reminder: your monthly pass renews on the 1st.', at: n - 3 * D }] },
      pruuf: { who: 'PRUUF', kind: 'service', read: n, msgs: [] },
    },
  };
}
const REPLIES = {
  mum: ['Ok. Eat something 🙏', 'Mind yourself on the road', 'Text me when you get in', 'Love you, call me later'],
  kez: ['Say less 😂', 'Bet. Saturday it is', 'Bring the hot sauce', 'lol you serious'],
  _: ['Ok 👍', 'Sounds good', 'Haha yes', 'Let me check and get back to you', 'Will do'],
};
const TINTS = ['#0369a1', '#7c3aed', '#b45309', '#047857', '#dc2626', '#be185d', '#0f766e', '#4f46e5'];
const tint = (s) => TINTS[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % TINTS.length];
const initials = (s) => s.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
const SHIELD = '<svg viewBox="0 0 26 28" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 2 3 6v7c0 6 4.2 10.4 10 13 5.8-2.6 10-7 10-13V6z"/><path d="m8.5 13.5 3.2 3.2 6-6.4"/></svg>';

const dayStart = (d) => new Date(d).setHours(0, 0, 0, 0);
const clock = (d) => new Date(d).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
function listTime(at) {
  const days = Math.round((dayStart(Date.now()) - dayStart(at)) / D);
  return days === 0 ? clock(at) : days === 1 ? 'Yesterday' : days < 7 ? new Date(at).toLocaleDateString(undefined, { weekday: 'long' }) : new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
function sepTime(at) {
  const days = Math.round((dayStart(Date.now()) - dayStart(at)) / D);
  return `${days === 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? new Date(at).toLocaleDateString(undefined, { weekday: 'long' }) : new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${clock(at)}`;
}

/**
 * @param {{ sms: () => Array<{body:string, at:number}>, sound: (kind:string)=>void, banner: (who:string, text:string, id:string)=>void,
 *           onUnread: (n:number)=>void, isCurrent: ()=>boolean }} env
 */
export function createMessages(env) {
  let S = load() || seed();
  if (!S.threads.pruuf) S.threads.pruuf = { who: 'PRUUF', kind: 'service', read: Date.now(), msgs: [] };
  persist(S);
  let view = null;
  let listSig = '';
  let screen = { name: 'list', id: null, q: '' };
  const timers = new Set();
  const later = (fn, ms) => { const t = setTimeout(() => { timers.delete(t); fn(); }, ms); timers.add(t); };

  /** Every thread with its messages in order. The PRUUF thread is made from the demo's text-message inbox. */
  function threads() {
    return Object.entries(S.threads).map(([id, t]) => {
      const msgs = id === 'pruuf' ? env.sms().map((m) => ({ f: 'them', t: m.body, at: m.at })).sort((a, b) => a.at - b.at) : t.msgs;
      const last = msgs[msgs.length - 1];
      return { id, ...t, msgs, last, unread: msgs.filter((m) => m.f === 'them' && m.at > t.read).length };
    }).filter((t) => t.msgs.length).sort((a, b) => b.last.at - a.last.at);
  }
  const sigOf = () => threads().map((t) => `${t.id}:${t.last.at}:${t.unread}`).join('|');
  const unread = () => threads().reduce((n, t) => n + t.unread, 0);
  const avatar = (t, cls = '') => t.id === 'pruuf'
    ? `<i class="mav sq ${cls}" style="background:linear-gradient(145deg,#e11d48,#7f0f22)">${SHIELD}</i>`
    : `<i class="mav ${t.kind === 'service' ? 'sq' : ''} ${cls}" style="background:${tint(t.who)}">${esc(initials(t.who))}</i>`;
  const markRead = (id) => { S.threads[id].read = Date.now(); persist(S); env.onUnread(unread()); };

  // ------------------------------------------------------------ list
  function list() {
    screen = { name: 'list', id: null, q: screen.q ?? '' };
    listSig = sigOf();
    const q = screen.q.trim().toLowerCase();
    const items = threads().filter((t) => !q || t.who.toLowerCase().includes(q) || t.msgs.some((m) => m.t.toLowerCase().includes(q)));
    view.innerHTML = `<div class="mx"><div class="mx-bar"><span></span><h1>Messages</h1><button class="mx-ico" id="mnew" aria-label="New message"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5H6.5A2.5 2.5 0 0 0 4 7.5v10A2.5 2.5 0 0 0 6.5 20h10a2.5 2.5 0 0 0 2.5-2.5V12"/><path d="M17.5 3.5a1.8 1.8 0 0 1 2.6 2.6L11 15.2 7.5 16l.8-3.5z"/></svg></button></div>
      <div class="mx-search"><input id="mq" type="search" placeholder="Search" aria-label="Search messages" value="${esc(screen.q)}"></div>
      <ul class="mx-list">${items.map((t) => `<li><button class="mrow" data-id="${esc(t.id)}">${t.unread ? '<b class="dot" aria-label="Unread"></b>' : '<b class="dot off"></b>'}${avatar(t)}<span class="mtx"><span class="mtop"><b>${esc(t.who)}</b><time>${esc(listTime(t.last.at))}</time></span><span class="mpv ${t.unread ? 'unr' : ''}">${t.last.f === 'me' ? '' : ''}${esc(t.last.t)}</span></span></button></li>`).join('') || `<li class="mx-empty">${q ? 'No results' : 'No messages yet'}</li>`}</ul></div>`;
    view.querySelectorAll('.mrow').forEach((b) => (b.onclick = () => { env.sound('tap'); thread(b.dataset.id); }));
    view.querySelector('#mnew').onclick = () => { env.sound('tap'); compose(); };
    const mq = view.querySelector('#mq');
    mq.oninput = () => { screen.q = mq.value; const pos = mq.selectionStart; list(); const n = view.querySelector('#mq'); n.focus(); n.setSelectionRange(pos, pos); };
  }

  // ------------------------------------------------------------ conversation
  function bubblesHtml(t) {
    let out = '', prevDay = 0, prevAt = 0, prevF = null;
    t.msgs.forEach((m, i) => {
      if (dayStart(m.at) !== prevDay || m.at - prevAt > 3 * H) out += `<p class="msep">${esc(sepTime(m.at))}</p>`;
      const next = t.msgs[i + 1];
      const tail = !next || next.f !== m.f || next.at - m.at > 5 * 60e3;
      out += `<div class="mb ${m.f === 'me' ? 'me' : 'them'} ${m.at > Date.now() - 1200 ? 'new' : ''} ${tail ? 'tail' : ''} ${prevF === m.f && m.at - prevAt < 5 * 60e3 ? 'cont' : ''}">${esc(m.t)}</div>`;
      prevDay = dayStart(m.at); prevAt = m.at; prevF = m.f;
    });
    const lastMe = [...t.msgs].reverse().find((m) => m.f === 'me');
    if (lastMe && t.msgs[t.msgs.length - 1] === lastMe) out += `<p class="mrcpt">${esc(lastMe.st || 'Delivered')}</p>`;
    return out;
  }
  function paintBody(t, stick = true) {
    const box = view.querySelector('.mbody');
    if (!box) return;
    const nearEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    const typing = view.querySelector('.typing') ? '<div class="mb them tail typing" aria-label="Typing"><i></i><i></i><i></i></div>' : '';
    box.innerHTML = bubblesHtml(t) + typing;
    if (stick || nearEnd) box.scrollTop = box.scrollHeight;
  }
  function thread(id, { focus = true } = {}) {
    const t = threads().find((x) => x.id === id) ?? { id, ...S.threads[id], msgs: S.threads[id]?.msgs ?? [] };
    if (!S.threads[id]) return list();
    screen = { name: 'thread', id, q: screen.q };
    markRead(id);
    const other = unread();
    const canReply = t.kind !== 'service';
    view.innerHTML = `<div class="mx th"><div class="mx-top"><button class="mback" id="mbk" aria-label="Back to Messages">‹${other ? `<em>${other}</em>` : ''}</button><span class="mwho">${avatar(t, 'sm')}<b>${esc(t.who)}</b></span><span class="mspace"></span></div>
      <div class="mbody" tabindex="0" role="log" aria-label="Conversation with ${esc(t.who)}"></div>
      ${canReply ? `<form class="mcomp" id="mf"><input id="mt" autocomplete="off" placeholder="Message" aria-label="Message"><button class="msend" id="ms" aria-label="Send" disabled><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V6M6 11l6-6 6 6"/></svg></button></form>`
      : `<p class="mnorep">${t.id === 'pruuf' ? 'Codes and alerts from PRUUF. You can’t reply to this sender.' : 'You can’t reply to this sender.'}</p>`}</div>`;
    paintBody(t);
    view.querySelector('#mbk').onclick = () => { env.sound('tap'); list(); };
    const f = view.querySelector('#mf');
    if (f) {
      const inp = f.querySelector('#mt'), btn = f.querySelector('#ms');
      inp.oninput = () => { btn.disabled = !inp.value.trim(); };
      f.onsubmit = (e) => { e.preventDefault(); const txt = inp.value.trim(); if (!txt) return; inp.value = ''; btn.disabled = true; send(id, txt); inp.focus({ preventScroll: true }); };
      if (focus && matchMedia('(pointer:fine)').matches) inp.focus({ preventScroll: true });
    }
  }

  function send(id, text) {
    const th = S.threads[id];
    th.msgs.push({ f: 'me', t: text, at: Date.now(), st: 'Delivered' });
    persist(S);
    env.sound('send');
    paintIfOpen(id);
    // The pretend contact reads it, types for a moment, then answers.
    later(() => { const m = th.msgs[th.msgs.length - 1]; if (m?.f === 'me') { m.st = 'Read'; persist(S); paintIfOpen(id); } }, 700);
    later(() => typing(id, true), 1000);
    later(() => {
      typing(id, false);
      const pool = REPLIES[id] ?? REPLIES._;
      th.msgs.push({ f: 'them', t: pool[Math.floor(Math.random() * pool.length)], at: Date.now() });
      persist(S);
      const open = env.isCurrent() && screen.name === 'thread' && screen.id === id;
      if (open) { markRead(id); env.sound('recv'); paintIfOpen(id); } else { env.onUnread(unread()); env.banner(th.who, th.msgs[th.msgs.length - 1].t, id); if (env.isCurrent() && screen.name === 'list') list(); }
    }, 2400 + Math.random() * 900);
  }
  function typing(id, on) {
    if (!(screen.name === 'thread' && screen.id === id)) return;
    const box = view.querySelector('.mbody');
    box?.querySelector('.typing')?.remove();
    if (on && box) { box.insertAdjacentHTML('beforeend', '<div class="mb them tail typing" aria-label="Typing"><i></i><i></i><i></i></div>'); box.scrollTop = box.scrollHeight; }
  }
  function paintIfOpen(id) {
    if (screen.name === 'thread' && screen.id === id) { const t = threads().find((x) => x.id === id); if (t) paintBody(t); }
  }

  // ------------------------------------------------------------ new message
  function compose() {
    screen = { name: 'new', id: null, q: screen.q };
    view.innerHTML = `<div class="mx th"><div class="mx-top"><button class="mcancel" id="mc">Cancel</button><span class="mwho"><b>New message</b></span><span class="mspace"></span></div>
      <form class="mnew" id="mf"><label>To: <input id="mto" autocomplete="off" placeholder="Name or number" aria-label="To"></label>
      <div class="mnewbody"></div>
      <div class="mcomp"><input id="mt" autocomplete="off" placeholder="Message" aria-label="Message"><button class="msend" id="ms" aria-label="Send" disabled><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V6M6 11l6-6 6 6"/></svg></button></div></form></div>`;
    const to = view.querySelector('#mto'), txt = view.querySelector('#mt'), btn = view.querySelector('#ms');
    const ok = () => { btn.disabled = !(to.value.trim() && txt.value.trim()); };
    to.oninput = txt.oninput = ok;
    view.querySelector('#mc').onclick = () => { env.sound('tap'); list(); };
    view.querySelector('#mf').onsubmit = (e) => {
      e.preventDefault();
      const who = to.value.trim(), text = txt.value.trim();
      if (!who || !text) return;
      const known = Object.entries(S.threads).find(([, t]) => t.kind === 'contact' && t.who.toLowerCase() === who.toLowerCase());
      const id = known ? known[0] : `c${Date.now()}`;
      if (!known) S.threads[id] = { who, kind: 'contact', read: Date.now(), msgs: [] };
      persist(S);
      thread(id, { focus: false });
      send(id, text);
    };
    if (matchMedia('(pointer:fine)').matches) to.focus({ preventScroll: true });
  }

  return {
    /** Show the app. A thread id opens that conversation straight away. */
    mount(v, id) { view = v; if (id && S.threads[id]) thread(id); else if (screen.name === 'thread' && S.threads[screen.id]) thread(screen.id, { focus: false }); else list(); },
    /** New text messages arrived or the clock moved: repaint what's on screen without losing what is being typed. */
    refresh() {
      env.onUnread(unread());
      if (!view || !env.isCurrent()) return;
      if (screen.name === 'list') { if (sigOf() !== listSig && !view.querySelector('#mq:focus')) list(); }
      else if (screen.name === 'thread') {
        const t = threads().find((x) => x.id === screen.id);
        if (t) { const before = view.querySelectorAll('.mb').length; if (t.msgs.length + (view.querySelector('.typing') ? 1 : 0) !== before) { if (t.unread) { markRead(t.id); env.sound('recv'); } paintBody(t); } }
      }
    },
    unread,
    isShowing: (id) => env.isCurrent() && screen.name === 'thread' && screen.id === id,
    open: thread,
    reset() { S = seed(); persist(S); screen = { name: 'list', id: null, q: '' }; timers.forEach(clearTimeout); timers.clear(); },
  };
}
