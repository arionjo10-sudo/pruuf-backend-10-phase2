// Browser wiring for the Phase 2 demo: localStorage for records, IndexedDB for non-exportable keys, and a
// read-only view of the Phase 1 demo store (the stand-in for GET /internal/v1/users/:id/assurance and events).
import { db, sync, POLICY } from './demo-store.js';
import { createIssuer, createWallet, createVerifier, newKeyPair, newVaultKey } from './core.js';

const PREFIX = 'pruuf.p2.';
const read = (k) => { try { return JSON.parse(localStorage.getItem(PREFIX + k)) || {}; } catch { return {}; } };
export const box = (k) => ({ get: () => read(k), set: (v) => localStorage.setItem(PREFIX + k, JSON.stringify(v)) });

const idb = () => new Promise((ok, bad) => {
  const r = indexedDB.open('pruuf-p2', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('keys');
  r.onsuccess = () => ok(r.result);
  r.onerror = () => bad(r.error);
});
const tx = async (mode, fn) => {
  const d = await idb();
  return new Promise((ok, bad) => {
    const t = d.transaction('keys', mode);
    const q = fn(t.objectStore('keys'));
    t.oncomplete = () => { d.close(); ok(q.result); };
    t.onerror = () => { d.close(); bad(t.error); };
  });
};
const cache = new Map();
const keyOf = (name, make) => {
  if (!cache.has(name)) {
    cache.set(name, (async () => {
      const found = await tx('readonly', (s) => s.get(name));
      if (found) return found;
      const fresh = await make();
      await tx('readwrite', (s) => s.put(fresh, name));
      return fresh;
    })());
  }
  return cache.get(name);
};
export const keys = { pair: (n) => keyOf(n, newKeyPair), vault: (n) => keyOf(n, newVaultKey) };

export function assurance(userId) {
  sync();
  const u = db.users[userId];
  const v = u?.verification ?? {};
  const rec = db.verifs.find((x) => x.userId === userId && !x.supersededAt);
  const idn = rec?.identity ?? {};
  const num = String(idn.document_number ?? '').replace(/\D/g, '');
  return {
    identity: { fullName: [idn.first_name, idn.last_name].filter(Boolean).join(' ') || null, documentType: idn.document_type ?? null, documentLast4: num ? num.slice(-4) : null },
    state: v.state ?? 'NONE',
    verified: v.state === 'VERIFIED' && Date.parse(v.expiresAt) > Date.now(),
    assuranceLevel: v.assuranceLevel ?? null,
    decisionBasis: rec?.decisionBasis === 'engine' ? 'automated' : 'manual_review',
    policyVersion: POLICY,
    verifiedAt: v.verifiedAt ?? null,
    expiresAt: v.expiresAt ?? null,
  };
}
const EVENT = { 'user.suspended': 'suspended' };
export function events() {
  sync();
  return db.audit.filter((e) => EVENT[e.action]).map((e) => ({ type: EVENT[e.action], userId: e.subject_id, at: e.ts }));
}

/** The person signed in to the citizen app in this tab, or null. In the demo, if this frame has no session
 *  (a second tab, a reload), it falls back to the last person seen, then to the newest verified person, because
 *  the demo has one person at a time. A real wallet would hold its own sign-in. */
export function signedIn() {
  sync();
  const token = sessionStorage.getItem('pruuf.token');
  const live = (token && db.sessions[token]?.userId) || null;
  try {
    if (live) { localStorage.setItem('pruuf.p2.lastUser', live); return live; }
    const last = localStorage.getItem('pruuf.p2.lastUser');
    if (last && db.users[last]) return last;
  } catch { /* storage blocked */ }
  const verified = Object.entries(db.users).filter(([, u]) => u?.verification?.state === 'VERIFIED')
    .sort((a, b) => Date.parse(b[1].verification.verifiedAt ?? 0) - Date.parse(a[1].verification.verifiedAt ?? 0));
  return verified[0]?.[0] ?? null;
}

export const issuer = createIssuer({ store: box('issuer'), keys, assurance, events });
export const wallet = createWallet({ store: box('wallet'), keys });
export const verifier = createVerifier({ store: box('verifier'), issuer });

// ---- protocol log, shown on both pages so an audience can see what travels
export const log = {
  add(from, to, note, body) { const l = (read('log').list ?? []).concat({ at: new Date().toISOString(), from, to, note, body }).slice(-30); box('log').set({ list: l }); },
  all: () => read('log').list ?? [],
  clear: () => box('log').set({ list: [] }),
};
export async function resetAll() {
  for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX)) localStorage.removeItem(k);
  cache.clear();
  await tx('readwrite', (s) => s.clear());
}

/** Inside the demo phone, links between apps switch apps instead of loading in the same one. */
export const inPhone = () => { try { return window.parent !== window && typeof window.parent.phoneOpen === 'function'; } catch { return false; } };
export const go = (url) => { const u = new URL(url, location.href).href; if (inPhone()) return window.parent.phoneOpen(u); location.href = u; };

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const fmtDate = (s) => (s ? new Date(s).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—');
export const logPanel = () => `<details class="proto"><summary>Behind the scenes: ${log.all().length} protocol message${log.all().length === 1 ? '' : 's'}</summary>
  ${log.all().map((m) => `<details><summary><b>${esc(m.from)} → ${esc(m.to)}</b> <span>${esc(m.note)}</span></summary><pre tabindex="0">${esc(JSON.stringify(m.body, null, 2))}</pre></details>`).join('') || '<p class="mut sm">Nothing has been sent yet.</p>'}</details>`;
