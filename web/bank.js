// Coralwind Bank is FICTIONAL. It shows how a bank would use PRUUF Verify for account opening. No account is opened.
const $ = document.getElementById('main');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STAR = '<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M3 12c4-4 8-4 12 0s8 4 14 0"/><path d="M3 20c4-4 8-4 12 0s8 4 14 0"/></svg>';
const SHIELD = '<svg viewBox="0 0 26 28" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 6v7c0 6 4.2 10.4 10 13 5.8-2.6 10-7 10-13V6z"/><path d="m8.5 13.5 3.2 3.2 6-6.4"/></svg>';
const PRODUCTS = {
  everyday: { name: 'Everyday Checking', sub: 'Free debit card, mobile banking, no minimum balance', fee: 'TT$0 / month' },
  student: { name: 'Student Checking', sub: 'For ages 18 to 25. Free transfers and a starter overdraft buffer', fee: 'TT$0 / month' },
};

const ic = (inner) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
const BI = {
  fee: ic('<circle cx="12" cy="12" r="9"/><path d="M15 9.2c-.6-.8-1.6-1.2-3-1.2-1.7 0-2.8.8-2.8 2s1 1.7 3 2.1 3 .9 3 2.1-1.1 2-2.9 2c-1.4 0-2.5-.5-3.2-1.4M12 6.5V8M12 16v1.5"/>'),
  phone: ic('<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>'),
  lock: ic('<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5M12 14.5v2.5"/>'),
  card: ic('<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 10h19M6.5 15h4"/>'),
  clock: ic('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  id: ic('<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><circle cx="8.5" cy="11" r="2"/><path d="M5.5 16c.6-1.6 1.7-2.3 3-2.3s2.4.7 3 2.3M14 10h5M14 13.5h4"/>'),
  check: ic('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  support: ic('<path d="M4 13v-1a8 8 0 0 1 16 0v1"/><rect x="3" y="13" width="4" height="6" rx="1.5"/><rect x="17" y="13" width="4" height="6" rx="1.5"/><path d="M19 19c0 1.5-1.5 2-4 2"/>'),
};
const groupNum = (n) => String(n).replace(/(\d{4})(?=\d)/g, '$1 ');
const money = (n) => `TT$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function confetti() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const cv = document.createElement('canvas');
  cv.className = 'confetti';
  cv.width = innerWidth; cv.height = innerHeight;
  document.body.appendChild(cv);
  const g = cv.getContext('2d');
  const cols = ['#e0a526', '#0f2a44', '#2f6aa3', '#14805e', '#c8102e', '#fff'];
  const bits = Array.from({ length: 140 }, () => ({ x: cv.width / 2 + (Math.random() - 0.5) * 200, y: cv.height * 0.32, vx: (Math.random() - 0.5) * 14, vy: -Math.random() * 13 - 4, r: Math.random() * 6, w: 6 + Math.random() * 6, h: 4 + Math.random() * 5, c: cols[(Math.random() * cols.length) | 0] }));
  let t = 0;
  const step = () => {
    g.clearRect(0, 0, cv.width, cv.height);
    for (const b of bits) { b.vy += 0.34; b.x += b.vx; b.y += b.vy; b.r += 0.2; g.save(); g.translate(b.x, b.y); g.rotate(b.r); g.globalAlpha = Math.max(0, 1 - t / 130); g.fillStyle = b.c; g.fillRect(-b.w / 2, -b.h / 2, b.w, b.h); g.restore(); }
    if (++t < 140) requestAnimationFrame(step); else cv.remove();
  };
  requestAnimationFrame(step);
}

function landing() {
  document.title = 'Coralwind Bank: Everyday Checking (demo)';
  $.innerHTML = `<section class="hero"><div class="stars"></div><div class="in">
    <div class="copy"><span class="eyebrow">${BI.check}Account opening in about 3 minutes</span><h1>Banking with the wind at your back.</h1><p>Open an Everyday Checking account from your phone. No branch visit, no paperwork, no monthly fee.</p>
    <div class="ctas"><a class="btn gold" href="/bank/apply">Open a checking account →</a><a class="btn ghostw" href="#how">How it works</a></div>
    <div class="proof"><div><b>TT$0</b><span>monthly fee</span></div><div><b>3 min</b><span>to open</span></div><div><b>24/7</b><span>card controls</span></div></div></div>
    <div class="stack"><div class="phonemock"><div class="pm-top"><span>9:41</span><span class="pm-notch"></span><span>5G ▮▮▮</span></div>
      <div class="pm-hi">Good morning</div><div class="pm-bal"><small>Available balance</small><b>TT$4,820.35</b></div>
      <div class="pm-bars"><i style="--h:38%"></i><i style="--h:62%"></i><i style="--h:46%"></i><i style="--h:80%"></i><i style="--h:55%"></i><i style="--h:92%"></i><i style="--h:70%"></i></div>
      <div class="pm-tx"><div><span class="d a"></span><p>Café Alma<small>Today</small></p><b>−TT$38.00</b></div><div><span class="d b"></span><p>Salary<small>Yesterday</small></p><b class="in">+TT$6,200.00</b></div><div><span class="d c"></span><p>Maxi-Taxi<small>Mon</small></p><b>−TT$12.00</b></div></div></div>
      <div class="debit"><div class="top"><span>Coralwind</span>${STAR}</div><div class="chip"></div><div class="num">•••• •••• •••• 2026</div><div class="row"><span>EVERYDAY CHECKING</span><span>DEBIT</span></div></div></div>
  </div></section>
  <section class="wrap"><div class="feats">
    <div class="card"><span class="ic">${BI.fee}</span><b>No monthly fee</b><p>Keep every dollar. No minimum balance, ever.</p></div>
    <div class="card"><span class="ic">${BI.phone}</span><b>Open it from your phone</b><p>Verify who you are with your ID and a selfie. About three minutes.</p></div>
    <div class="card"><span class="ic">${BI.lock}</span><b>Your ID stays private</b><p>We get a yes or no from PRUUF Verify, not your ID photos.</p></div>
  </div>
  <div class="trust"><i>${BI.lock}</i><span>Identity verification provided by <b>PRUUF Verify</b>. Coralwind never sees your ID images.</span></div></section>
  <section class="how" id="how"><div class="wrap"><h2>Open an account in three steps</h2><div class="hsteps">
    <div><em>1</em><b>Choose your account</b><p>Pick Everyday or Student Checking. Nothing to print or sign.</p></div>
    <div><em>2</em><b>Verify with PRUUF</b><p>Confirm your phone, add your ID and take a quick selfie.</p></div>
    <div><em>3</em><b>Start banking</b><p>Get your decision straight away and your debit card on its way.</p></div></div></div></section>
  <section class="wrap" id="faq"><h2 class="h2">Questions people ask</h2><div class="faq">
    <details><summary>Do I need to visit a branch?</summary><p>No. You can open the account entirely from your phone.</p></details>
    <details><summary>What do I need to verify my identity?</summary><p>A mobile number, a national ID, driver’s permit or passport, and a camera for a selfie.</p></details>
    <details><summary>Does Coralwind keep my ID photos?</summary><p>No. PRUUF Verify checks your ID and tells Coralwind only whether you’re verified and how strongly.</p></details>
    <details><summary>Is this a real bank?</summary><p>No. Coralwind Bank is fictional and exists only to demonstrate PRUUF Verify. No account is opened and no money moves.</p></details></div></section>`;
}

function apply() {
  document.title = 'Open an account · Coralwind Bank (demo)';
  let product = 'everyday';
  const BEN = { everyday: ['Free Coralwind debit card', 'Mobile banking and card controls', 'No minimum balance'], student: ['For ages 18 to 25', 'Free transfers', 'Starter overdraft buffer'] };
  $.innerHTML = `<div class="narrow wide"><div class="steps"><span class="on">1. Choose account</span><span>2. Verify identity</span><span>3. Decision</span></div>
    <div class="applygrid"><div>
    <h1>Which account would you like?</h1><p class="lead">You can add savings later.</p>
    ${Object.entries(PRODUCTS).map(([k, p]) => `<button class="prod" data-p="${k}" aria-pressed="${k === product}"><span class="pi">${BI.card}</span><div><b>${p.name}</b><small>${p.sub}</small><ul>${BEN[k].map((x) => `<li>${BI.check}${x}</li>`).join('')}</ul></div><span class="r">${p.fee}</span></button>`).join('')}
    <div class="pruuf">${SHIELD}<div><b>Next, confirm who you are with PRUUF Verify.</b><br>You’ll use your phone number, your national ID or passport, and a selfie. Coralwind receives only whether you’re verified and how strongly, not your ID images.</div></div>
    <label class="agree"><input type="checkbox" id="ok"><span>I agree to the account terms and to Coralwind requesting my verification result from PRUUF Verify. (Demo terms; nothing is opened.)</span></label>
    <button class="btn navy" id="go" disabled style="width:100%">Verify my identity with PRUUF →</button></div>
    <aside class="card need"><h3>What you’ll need</h3><ul><li>${BI.phone}<span><b>A mobile number</b><small>We text you a code</small></span></li><li>${BI.id}<span><b>Your ID</b><small>National ID, permit or passport</small></span></li><li>${BI.card}<span><b>A selfie</b><small>Good light, no hat or glasses</small></span></li><li>${BI.clock}<span><b>About 3 minutes</b><small>Start to finish</small></span></li></ul></aside></div></div>`;
  $.querySelectorAll('.prod').forEach((b) => (b.onclick = () => { product = b.dataset.p; $.querySelectorAll('.prod').forEach((x) => x.setAttribute('aria-pressed', x === b)); }));
  const ok = $.querySelector('#ok'), go = $.querySelector('#go');
  ok.onchange = () => (go.disabled = !ok.checked);
  go.onclick = () => {
    try { sessionStorage.setItem('coralwind.product', product); } catch {}
    location.href = `/?partner=coralwind`;
  };
}

async function decision() {
  document.title = 'Your application · Coralwind Bank (demo)';
  const ref = new URLSearchParams(location.search).get('ref');
  let product = 'everyday';
  try { product = sessionStorage.getItem('coralwind.product') || 'everyday'; } catch {}
  const P = PRODUCTS[product] ?? PRODUCTS.everyday;
  const head = `<div class="steps"><span class="on">1. Choose account</span><span class="on">2. Verify identity</span><span class="on">3. Decision</span></div>`;
  if (!ref) { $.innerHTML = `<div class="narrow">${head}<h1>We couldn’t find your application</h1><p class="lead">Please start again.</p><a class="btn navy" href="/bank/apply">Start again</a></div>`; return; }
  $.innerHTML = `<div class="narrow center">${head}<div class="spin"></div><h2>Reviewing your application…</h2><p class="lead" id="ph">Receiving your PRUUF Verify result</p>
    <ul class="prog" id="prog"><li class="act"><i></i>Receiving your PRUUF Verify result</li><li><i></i>Confirming your details</li><li><i></i>Setting up your account</li></ul></div>`;
  const pg = [...document.querySelectorAll('#prog li')];
  const mark = (n) => pg.forEach((li, k) => (li.className = k < n ? 'done' : k === n ? 'act' : ''));
  let d;
  try {
    const [res] = await Promise.all([fetch(`/bank/api/decision/${encodeURIComponent(ref)}`), sleep(1400)]);
    d = await res.json();
    if (!res.ok) throw new Error(d?.error?.message || 'error');
    const ph = document.getElementById('ph'); if (ph) ph.textContent = 'Setting up your account';
    mark(1); await sleep(700); mark(2); await sleep(800); mark(3);
  } catch {
    $.innerHTML = `<div class="narrow center">${head}<div class="badge bad">!</div><h1>Something went wrong</h1><p class="lead">We couldn’t load your application. Please try again.</p><a class="btn navy" href="/bank/apply">Start again</a></div>`;
    return;
  }
  const lvl = { enhanced: 'Enhanced (device-bound)', standard: 'Standard' }[d.identity.assuranceLevel] ?? '—';
  if (d.decision === 'approved') {
    const a = d.account;
    const acctNo = `0${String(a.last4).padStart(4, '0')}`;
    $.innerHTML = `<div class="narrow center" style="max-width:820px">${head}<div class="badge good">✓</div>
      <h1>You’ve been approved for ${esc(P.name)}</h1><p class="lead">Welcome to Coralwind. Your account is open and your debit card is on its way.</p>
      <div class="acct"><div class="debit" style="max-width:none"><div class="top"><span>Coralwind</span>${STAR}</div><div class="chip"></div><div class="num">•••• •••• •••• ${esc(a.last4)}</div><div class="row"><span>${esc(P.name.toUpperCase())}</span><span>DEBIT</span></div></div>
      <div class="card"><div class="bal"><small>Available balance</small><b>${money(0)}</b></div>
        <div class="kv" style="margin-top:10px"><div><span>Account</span><span>Checking •••• ${esc(a.last4)}</span></div><div><span>Account number</span><span class="mono">${groupNum('4820' + acctNo)}</span></div><div><span>Monthly fee</span><span>${esc(P.fee)}</span></div><div><span>Identity check</span><span>PRUUF Verify · ${esc(lvl)}</span></div><div><span>Opened</span><span>${new Date(a.openedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}</span></div></div></div></div>
      <div class="next card"><h3>What happens next</h3><ol><li><b>Add money</b><small>Transfer from another bank or set up direct deposit.</small></li><li><b>Your card arrives</b><small>In 5 to 7 days. You can freeze or unfreeze it any time in the app.</small></li><li><b>Turn on alerts</b><small>Get a message for every purchase.</small></li></ol></div>
      <div class="acts"><button class="btn gold" disabled title="Demo">Add money</button><button class="btn line" disabled title="Demo">Set up direct deposit</button><a class="btn line" href="/bank">Back to home</a></div>
      <p class="tiny">Demo only. Coralwind Bank is fictional; no account exists and the account number is made up. A PRUUF verification is not by itself a full regulatory KYC check; a real bank would add its own checks.</p></div>`;
    confetti();
  } else if (d.decision === 'pending') {
    $.innerHTML = `<div class="narrow center">${head}<div class="badge warn">⏳</div><h1>Your application is on hold</h1>
      <p class="lead">We’re waiting for your identity check to finish. A person at PRUUF Verify is taking a closer look. We’ll let you know as soon as it’s done.</p>
      <div class="acts"><button class="btn navy" id="again">Check again</button><a class="btn line" href="/bank">Back to home</a></div></div>`;
    $.querySelector('#again').onclick = decision;
  } else {
    $.innerHTML = `<div class="narrow center">${head}<div class="badge bad">✕</div><h1>We can’t open your account right now</h1>
      <p class="lead">We weren’t able to confirm your identity. You can try verifying again, or visit a branch with your ID.</p>
      <div class="acts"><a class="btn navy" href="/?partner=coralwind">Try verifying again</a><a class="btn line" href="/bank">Back to home</a></div></div>`;
  }
}

(({ '/bank': landing, '/bank/apply': apply, '/bank/decision': decision })[location.pathname.replace(/\/$/, '')] ?? landing)();
