// Two invented services that accept the PRUUF ID: Coralwind Bank and Tamarind Mobile. ?svc=<key> opens one as
// its own app (that is how the demo phone shows them); with no key you pick one.
import { VERIFIERS } from './core.js';
import { verifier, box, log, esc, logPanel, go, inPhone } from './env.js';

const $ = document.getElementById('app');
const q = new URLSearchParams(location.search);
const BRAND = {
  coralwind: { cls: 'coral', tag: 'Banking for the islands', cta: 'Open Everyday Checking', blurb: 'No branch visit and no ID photos. Prove who you are with the PRUUF ID in your wallet.', done: 'Your Everyday Checking account is open', next: 'Your debit card will be posted to you. This is a demo: no account exists.' },
  tamarind: { cls: 'tam', tag: 'Stay connected', cta: 'Register a new SIM', blurb: 'Every SIM must be registered to a person. Your PRUUF ID does that in seconds.', done: 'Your new SIM is registered', next: 'Put the SIM in your phone to start using it. This is a demo: no SIM exists.' },
};
const LOGO = { coralwind: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M3 18c3-1 5-4 6-8M9 10c1 3 3 5 6 6M15 16c2-2 3-5 3-9M12 21V12M6 21h12"/></svg>',
  tamarind: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 12a10 10 0 0 1 14 0M8 15a6 6 0 0 1 8 0"/><circle cx="12" cy="18.5" r="1.3"/></svg>' };

function page(key, body, foot = '') {
  const v = VERIFIERS[key], b = BRAND[key];
  document.body.className = b ? `svc ${b.cls}` : '';
  $.innerHTML = `${b ? `<header class="svc-head"><i class="svc-logo">${LOGO[key]}</i><div><b>${esc(v.name)}</b><small>${esc(b.tag)}</small></div><span class="pill">demo</span></header>`
    : '<header class="top"><div class="logo">Demo services</div><span class="pill">invented companies</span></header>'}
    <main class="body">${body}</main><footer class="foot">${foot}${inPhone() ? '' : '<a class="btn ghost" href="../wallet/">Open my wallet</a>'}</footer>`;
  $.querySelector('h1')?.focus({ preventScroll: true });
}
const card = (cls, title, text) => `<div class="verdict ${cls}" role="status"><b>${esc(title)}</b><p>${esc(text)}</p></div>`;
const restart = (key) => (inPhone() ? `<a class="btn ghost" href="./?svc=${key}">Done</a>` : '<a class="btn ghost" href="./">Try another service</a>');

async function ask(key) {
  const request = await verifier.createRequest(key);
  log.add(VERIFIERS[key].name, 'Wallet', 'authorization request', request);
  go(`../wallet/?request=${encodeURIComponent(request.id)}`);
}

function landing(key) {
  const v = VERIFIERS[key], b = BRAND[key];
  page(key, `<section class="svc-hero"><h1 tabindex="-1">${esc(b.cta)}</h1><p>${esc(b.blurb)}</p></section>
    <ol class="svc-steps"><li>Tap the button below</li><li>Your wallet asks if you want to share</li><li>${esc(v.name)} gets a yes or no, nothing else</li></ol>
    <p class="note">Needs a PRUUF ID at ${v.minLevel > 1 ? 'Standard level or higher' : 'any verified level'}.</p>`,
  '<button class="btn" id="go">Verify with PRUUF Wallet</button>');
  document.getElementById('go').onclick = (e) => { e.currentTarget.disabled = true; ask(key); };
}

function pick() {
  page(null, `<h1 tabindex="-1">Pick a service</h1><p class="lead">Each one asks your wallet a yes or no question. Neither sees your ID.</p>
    <div class="cards">${Object.entries(VERIFIERS).map(([k, v]) => `<button class="opt" data-k="${k}"><div><b>${esc(v.name)}</b><small>To ${esc(v.what)}</small></div></button>`).join('')}</div>
    <p class="note">To see a withdrawal: suspend the person in the <a href="../admin/">staff console</a>, then try again.</p>`);
  $.querySelectorAll('[data-k]').forEach((b) => (b.onclick = () => ask(b.dataset.k)));
}

async function result(id) {
  const r = verifier.get(id);
  if (!r) return q.get('svc') ? landing(q.get('svc')) : pick();
  const key = r.key, v = VERIFIERS[key], b = BRAND[key];
  const out = box('outbox').get();
  const mine = out.requestId === id ? out : null;
  if (q.get('declined')) return page(key, `<h1 tabindex="-1">Nothing was shared</h1>${card('warn', 'You said no', `${v.name} learned nothing about you.`)}`, `<button class="btn" id="retry">Try again</button>${restart(key)}`), wireRetry(key);
  if (mine?.refused) return page(key, `<h1 tabindex="-1">We couldn’t confirm you</h1>${card('bad', 'Not verified', mine.refused.message)}`, restart(key));
  if (!mine?.answer) return page(key, `<h1 tabindex="-1">Waiting for your wallet</h1>${card('warn', 'No answer yet', 'Open your wallet to answer the request.')}`, restart(key));

  const last = box('last').get();
  let verdict;
  if (r.answeredAt && last.id === id) verdict = last;
  else {
    try {
      const res = await verifier.verify(mine.answer);
      const seen = box('customers').get();
      const returning = !!seen[`${key}:${res.nullifier}`];
      box('customers').set({ ...seen, [`${key}:${res.nullifier}`]: true });
      verdict = { id, ok: true, returning, nullifier: res.nullifier };
    } catch (e) { verdict = { id, ok: false, message: e.message }; }
    box('last').set(verdict);
  }
  if (!verdict.ok) return page(key, `<h1 tabindex="-1">We couldn’t confirm you</h1>${card('bad', 'Not verified', verdict.message)}`, restart(key));
  page(key, `<h1 tabindex="-1">${verdict.returning ? 'Welcome back' : esc(b.done)}</h1>
    ${card('good', 'Verified by PRUUF', `${verdict.returning ? 'We recognised you from before.' : b.next} No ID was uploaded.`)}
    <div class="kv"><div><span>What ${esc(v.name)} stored</span><span>Verified: yes</span></div><div><span>Its ID for you</span><span class="mono">${esc(verdict.nullifier.slice(0, 16))}</span></div></div>
    <p class="note">The other service gets a different ID, so the two cannot match their records on it.</p>
    <details class="proto"><summary>Try to break it (for the demo)</summary><p class="sm mut">Send the same answer a second time, as a thief who copied it would.</p><button class="btn ghost" id="replay">Replay the answer</button><div id="out"></div></details>
    ${logPanel()}`, restart(key));
  document.getElementById('replay').onclick = async () => {
    try { await verifier.verify(mine.answer); } catch (e) { document.getElementById('out').innerHTML = card('bad', 'Refused', e.message); }
  };
}
function wireRetry(key) { document.getElementById('retry').onclick = (e) => { e.currentTarget.disabled = true; ask(key); }; }

const run = q.get('request') ? result(q.get('request')) : q.get('svc') && VERIFIERS[q.get('svc')] ? Promise.resolve(landing(q.get('svc'))) : Promise.resolve(pick());
run.catch((e) => page(null, `<h1 tabindex="-1">Something went wrong</h1><p class="lead">${esc(e.message)}</p>`));
