// Dev-only sample pictures, drawn in the browser so the demo needs no real photos.
// Everything here is invented: the person is an illustration, the card is a SPECIMEN and says so on its face.

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const toBlob = (c, q = 0.9) => new Promise((ok) => c.toBlob(ok, 'image/jpeg', q));

function grain(g, w, h, amount, seed) {
  const r = rng(seed), img = g.getImageData(0, 0, w, h), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (r() - 0.5) * amount;
    d[i] += n; d[i + 1] += n; d[i + 2] += n;
  }
  g.putImageData(img, 0, 0);
}

/**
 * An illustrated portrait. (cx, cy) is the middle of the face and s is about half the head's height.
 * The same person is used for the selfie and for the photo on the card, so the two "match".
 */
function drawPerson(g, cx, cy, s, o = {}) {
  const male = o.sex === 'M';
  const skin = o.skin || ['#f0c3a0', '#d79c74', '#a8704f'];
  const hair = o.hair || '#1d130e';
  const hair2 = o.hair2 || '#46291b';
  const shirt = o.shirt || '#2f4f7f';
  const jaw = male ? 0.7 : 0.62;
  g.save();
  g.lineCap = 'round';
  g.lineJoin = 'round';

  // long hair behind the head
  if (!male) {
  const back = g.createLinearGradient(0, cy - s, 0, cy + 2.2 * s);
  back.addColorStop(0, hair); back.addColorStop(1, '#0f0906');
  g.fillStyle = back;
  g.beginPath();
  g.moveTo(cx - 0.92 * s, cy + 0.25 * s);
  g.bezierCurveTo(cx - 1.25 * s, cy - 1.6 * s, cx + 1.25 * s, cy - 1.6 * s, cx + 0.92 * s, cy + 0.25 * s);
  g.bezierCurveTo(cx + 1.3 * s, cy + 1.0 * s, cx + 1.25 * s, cy + 1.8 * s, cx + 1.2 * s, cy + 2.4 * s);
  g.lineTo(cx - 1.2 * s, cy + 2.4 * s);
  g.bezierCurveTo(cx - 1.25 * s, cy + 1.8 * s, cx - 1.3 * s, cy + 1.0 * s, cx - 0.92 * s, cy + 0.25 * s);
  g.fill();
  }

  if (male) {
    // the back of a short haircut, so no gap shows at the temples
    g.fillStyle = hair;
    g.beginPath(); g.ellipse(cx, cy - 0.3 * s, 0.96 * s, 0.86 * s, 0, Math.PI * 0.92, Math.PI * 2.08); g.fill();
  }

  // neck and chest
  const neck = g.createLinearGradient(0, cy + 0.5 * s, 0, cy + 1.5 * s);
  neck.addColorStop(0, skin[1]); neck.addColorStop(1, skin[0]);
  g.fillStyle = neck;
  g.beginPath();
  const nw = male ? 0.42 : 0.33;
  g.moveTo(cx - nw * s, cy + 0.5 * s);
  g.lineTo(cx - (nw + 0.02) * s, cy + 1.0 * s);
  g.lineTo(cx - 0.75 * s, cy + 1.25 * s);
  g.lineTo(cx + 0.75 * s, cy + 1.25 * s);
  g.lineTo(cx + (nw + 0.02) * s, cy + 1.0 * s);
  g.lineTo(cx + nw * s, cy + 0.5 * s);
  g.closePath(); g.fill();

  // top, with a scooped neckline
  const sh = g.createLinearGradient(cx - 2 * s, cy + s, cx + 2 * s, cy + 3 * s);
  sh.addColorStop(0, shirt); sh.addColorStop(1, '#1b2f52');
  g.fillStyle = sh;
  g.beginPath();
  g.moveTo(cx - 3 * s, cy + 3.2 * s);
  g.lineTo(cx - 2.5 * s, cy + 1.9 * s);
  g.bezierCurveTo(cx - 2.1 * s, cy + 1.35 * s, cx - 1.2 * s, cy + 1.2 * s, cx - 0.72 * s, cy + 1.12 * s);
  g.bezierCurveTo(cx - 0.55 * s, cy + 1.45 * s, cx + 0.55 * s, cy + 1.45 * s, cx + 0.72 * s, cy + 1.12 * s);
  g.bezierCurveTo(cx + 1.2 * s, cy + 1.2 * s, cx + 2.1 * s, cy + 1.35 * s, cx + 2.5 * s, cy + 1.9 * s);
  g.lineTo(cx + 3 * s, cy + 3.2 * s);
  g.closePath(); g.fill();
  if (male) {
    // shirt collar and a button placket
    g.fillStyle = o.collar || '#eef1f4';
    for (const sx of [-1, 1]) {
      g.beginPath();
      g.moveTo(cx + sx * 0.5 * s, cy + 1.02 * s);
      g.lineTo(cx + sx * 0.95 * s, cy + 1.2 * s);
      g.lineTo(cx + sx * 0.12 * s, cy + 1.62 * s);
      g.lineTo(cx, cy + 1.38 * s);
      g.closePath(); g.fill();
    }
    g.strokeStyle = 'rgba(0,0,0,.18)'; g.lineWidth = 0.02 * s;
    g.beginPath(); g.moveTo(cx, cy + 1.4 * s); g.lineTo(cx, cy + 3.2 * s); g.stroke();
    g.fillStyle = 'rgba(255,255,255,.7)';
    for (const y of [1.9, 2.4, 2.9]) { g.beginPath(); g.arc(cx + 0.06 * s, cy + y * s, 0.035 * s, 0, 7); g.fill(); }
  }

  // shadow under the chin
  const chinShadow = g.createRadialGradient(cx, cy + 0.92 * s, 0, cx, cy + 0.92 * s, 0.7 * s);
  chinShadow.addColorStop(0, 'rgba(70,30,20,.38)'); chinShadow.addColorStop(1, 'rgba(70,30,20,0)');
  g.fillStyle = chinShadow;
  g.fillRect(cx - s, cy + 0.5 * s, 2 * s, 1 * s);

  // ears
  g.fillStyle = skin[1];
  for (const sx of [-1, 1]) { g.beginPath(); g.ellipse(cx + sx * 0.83 * s, cy + 0.08 * s, 0.1 * s, 0.2 * s, 0, 0, 7); g.fill(); }

  // head
  const face = g.createRadialGradient(cx - 0.25 * s, cy - 0.35 * s, 0.1 * s, cx, cy + 0.1 * s, 1.25 * s);
  face.addColorStop(0, skin[0]); face.addColorStop(0.65, skin[1]); face.addColorStop(1, skin[2]);
  g.fillStyle = face;
  g.beginPath();
  g.moveTo(cx, cy - s);
  g.bezierCurveTo(cx + 0.86 * s, cy - s, cx + 0.9 * s, cy + 0.2 * s, cx + jaw * s, cy + 0.62 * s);
  g.bezierCurveTo(cx + (jaw - 0.16) * s, cy + 0.98 * s, cx + 0.24 * s, cy + 1.04 * s, cx, cy + 1.04 * s);
  g.bezierCurveTo(cx - 0.24 * s, cy + 1.04 * s, cx - (jaw - 0.16) * s, cy + 0.98 * s, cx - jaw * s, cy + 0.62 * s);
  g.bezierCurveTo(cx - 0.9 * s, cy + 0.2 * s, cx - 0.86 * s, cy - s, cx, cy - s);
  g.fill();

  if (male && o.beard) {
    // short beard and moustache, kept inside the face outline
    g.save();
    g.beginPath();
    g.moveTo(cx - jaw * s, cy + 0.3 * s);
    g.bezierCurveTo(cx - jaw * s, cy + 0.85 * s, cx - 0.3 * s, cy + 1.06 * s, cx, cy + 1.06 * s);
    g.bezierCurveTo(cx + 0.3 * s, cy + 1.06 * s, cx + jaw * s, cy + 0.85 * s, cx + jaw * s, cy + 0.3 * s);
    g.bezierCurveTo(cx + 0.45 * s, cy + 0.55 * s, cx + 0.3 * s, cy + 0.42 * s, cx, cy + 0.44 * s);
    g.bezierCurveTo(cx - 0.3 * s, cy + 0.42 * s, cx - 0.45 * s, cy + 0.55 * s, cx - jaw * s, cy + 0.3 * s);
    g.fillStyle = 'rgba(28,18,12,.62)'; g.fill();
    g.restore();
  }

  // cheeks
  for (const sx of [-1, 1]) {
    const ch = g.createRadialGradient(cx + sx * 0.42 * s, cy + 0.34 * s, 0, cx + sx * 0.42 * s, cy + 0.34 * s, 0.3 * s);
    ch.addColorStop(0, male ? 'rgba(180,90,80,.12)' : 'rgba(214,110,100,.30)'); ch.addColorStop(1, 'rgba(214,110,100,0)');
    g.fillStyle = ch; g.fillRect(cx + sx * 0.42 * s - 0.3 * s, cy + 0.04 * s, 0.6 * s, 0.6 * s);
  }

  // eyebrows
  g.strokeStyle = '#2a170f'; g.lineWidth = (male ? 0.085 : 0.05) * s;
  for (const sx of [-1, 1]) {
    g.beginPath();
    g.moveTo(cx + sx * 0.14 * s, cy - 0.26 * s);
    g.quadraticCurveTo(cx + sx * 0.36 * s, cy - (male ? 0.36 : 0.42) * s, cx + sx * 0.6 * s, cy - (male ? 0.3 : 0.27) * s);
    g.stroke();
  }

  // eyes
  for (const sx of [-1, 1]) {
    const ex = cx + sx * 0.33 * s, ey = cy - 0.08 * s;
    g.fillStyle = 'rgba(120,60,50,.18)'; // soft lid shadow
    g.beginPath(); g.ellipse(ex, ey - 0.04 * s, 0.2 * s, 0.1 * s, 0, 0, 7); g.fill();
    g.fillStyle = '#fbf7f2';
    g.beginPath(); g.moveTo(ex - 0.17 * s, ey); g.quadraticCurveTo(ex, ey - 0.15 * s, ex + 0.17 * s, ey); g.quadraticCurveTo(ex, ey + 0.1 * s, ex - 0.17 * s, ey); g.fill();
    g.save();
    g.beginPath(); g.moveTo(ex - 0.17 * s, ey); g.quadraticCurveTo(ex, ey - 0.15 * s, ex + 0.17 * s, ey); g.quadraticCurveTo(ex, ey + 0.1 * s, ex - 0.17 * s, ey); g.clip();
    const iris = g.createRadialGradient(ex, ey, 0, ex, ey, 0.085 * s);
    iris.addColorStop(0, '#2b1a10'); iris.addColorStop(0.6, '#5a3a22'); iris.addColorStop(1, '#241409');
    g.fillStyle = iris; g.beginPath(); g.arc(ex, ey - 0.005 * s, 0.085 * s, 0, 7); g.fill();
    g.fillStyle = '#080503'; g.beginPath(); g.arc(ex, ey - 0.005 * s, 0.04 * s, 0, 7); g.fill();
    g.fillStyle = 'rgba(255,255,255,.9)'; g.beginPath(); g.arc(ex - 0.03 * s, ey - 0.03 * s, 0.018 * s, 0, 7); g.fill();
    g.restore();
    g.strokeStyle = '#1c0f09'; g.lineWidth = 0.034 * s;
    g.beginPath(); g.moveTo(ex - 0.18 * s, ey + 0.005 * s); g.quadraticCurveTo(ex, ey - 0.16 * s, ex + 0.18 * s, ey + 0.005 * s); g.stroke();
    g.lineWidth = 0.015 * s; g.strokeStyle = 'rgba(60,30,20,.45)';
    g.beginPath(); g.moveTo(ex - 0.14 * s, ey + 0.05 * s); g.quadraticCurveTo(ex, ey + 0.1 * s, ex + 0.14 * s, ey + 0.05 * s); g.stroke();
  }

  // nose
  const nose = g.createRadialGradient(cx, cy + 0.3 * s, 0, cx, cy + 0.3 * s, 0.17 * s);
  nose.addColorStop(0, 'rgba(120,60,40,.30)'); nose.addColorStop(1, 'rgba(120,60,40,0)');
  g.fillStyle = nose; g.fillRect(cx - 0.2 * s, cy + 0.12 * s, 0.4 * s, 0.38 * s);
  g.strokeStyle = 'rgba(110,55,38,.42)'; g.lineWidth = 0.022 * s;
  g.beginPath(); g.moveTo(cx - 0.03 * s, cy - 0.04 * s); g.quadraticCurveTo(cx - 0.09 * s, cy + 0.22 * s, cx - 0.1 * s, cy + 0.32 * s); g.stroke();
  g.beginPath(); g.moveTo(cx - 0.12 * s, cy + 0.34 * s); g.quadraticCurveTo(cx, cy + 0.42 * s, cx + 0.12 * s, cy + 0.34 * s); g.stroke();
  g.fillStyle = 'rgba(255,255,255,.14)'; g.beginPath(); g.ellipse(cx + 0.02 * s, cy + 0.12 * s, 0.025 * s, 0.13 * s, 0, 0, 7); g.fill();

  // mouth
  const my = cy + 0.6 * s;
  if (o.smile) {
    g.fillStyle = male ? '#4a1e1e' : '#5c1f27';
    g.beginPath(); g.moveTo(cx - 0.27 * s, my - 0.02 * s); g.quadraticCurveTo(cx, my + 0.05 * s, cx + 0.27 * s, my - 0.02 * s); g.quadraticCurveTo(cx, my + 0.26 * s, cx - 0.27 * s, my - 0.02 * s); g.fill();
    g.fillStyle = '#fdf8f3';
    g.beginPath(); g.moveTo(cx - 0.24 * s, my - 0.01 * s); g.quadraticCurveTo(cx, my + 0.05 * s, cx + 0.24 * s, my - 0.01 * s); g.quadraticCurveTo(cx, my + 0.12 * s, cx - 0.24 * s, my - 0.01 * s); g.fill();
    g.strokeStyle = male ? '#7a4a40' : '#a2434b'; g.lineWidth = 0.05 * s;
    g.beginPath(); g.moveTo(cx - 0.29 * s, my - 0.03 * s); g.quadraticCurveTo(cx, my + 0.05 * s, cx + 0.29 * s, my - 0.03 * s); g.stroke();
    g.beginPath(); g.moveTo(cx - 0.26 * s, my + 0.01 * s); g.quadraticCurveTo(cx, my + 0.28 * s, cx + 0.26 * s, my + 0.01 * s); g.stroke();
  } else {
    g.strokeStyle = male ? '#6e3c36' : '#9b4048'; g.lineWidth = 0.06 * s;
    g.beginPath(); g.moveTo(cx - 0.24 * s, my); g.quadraticCurveTo(cx, my + 0.05 * s, cx + 0.24 * s, my); g.stroke();
    g.strokeStyle = male ? '#8a5048' : '#b25a60'; g.lineWidth = 0.07 * s;
    g.beginPath(); g.moveTo(cx - 0.2 * s, my + 0.06 * s); g.quadraticCurveTo(cx, my + 0.14 * s, cx + 0.2 * s, my + 0.06 * s); g.stroke();
  }

  if (male) {
  // short hair: a close crop with a soft side part
  const mh = g.createLinearGradient(cx - s, cy - s, cx + s, cy);
  mh.addColorStop(0, hair2); mh.addColorStop(0.5, hair); mh.addColorStop(1, '#0c0705');
  g.fillStyle = mh;
  g.beginPath();
  g.moveTo(cx - 0.9 * s, cy + 0.02 * s);
  g.bezierCurveTo(cx - 1.02 * s, cy - 1.42 * s, cx + 1.02 * s, cy - 1.42 * s, cx + 0.9 * s, cy + 0.02 * s);
  g.bezierCurveTo(cx + 0.86 * s, cy - 0.3 * s, cx + 0.78 * s, cy - 0.58 * s, cx + 0.42 * s, cy - 0.7 * s);
  g.bezierCurveTo(cx + 0.1 * s, cy - 0.76 * s, cx - 0.2 * s, cy - 0.66 * s, cx - 0.36 * s, cy - 0.74 * s);
  g.bezierCurveTo(cx - 0.7 * s, cy - 0.6 * s, cx - 0.86 * s, cy - 0.32 * s, cx - 0.9 * s, cy + 0.02 * s);
  g.fill();
  g.strokeStyle = 'rgba(255,255,255,.08)'; g.lineWidth = 0.02 * s;
  g.beginPath(); g.moveTo(cx - 0.36 * s, cy - 0.74 * s); g.quadraticCurveTo(cx - 0.3 * s, cy - 1.0 * s, cx - 0.1 * s, cy - 1.16 * s); g.stroke();
  } else {
  // hair in front: a side-parted fringe and two locks over the shoulders
  const fr = g.createLinearGradient(cx - s, cy - s, cx + s, cy);
  fr.addColorStop(0, hair2); fr.addColorStop(0.5, hair); fr.addColorStop(1, '#120a06');
  g.fillStyle = fr;
  g.beginPath();
  g.moveTo(cx - 0.93 * s, cy + 0.4 * s);
  g.bezierCurveTo(cx - 1.18 * s, cy - 1.62 * s, cx + 1.18 * s, cy - 1.62 * s, cx + 0.93 * s, cy + 0.4 * s);
  g.bezierCurveTo(cx + 0.88 * s, cy - 0.15 * s, cx + 0.62 * s, cy - 0.56 * s, cx + 0.12 * s, cy - 0.64 * s);
  g.bezierCurveTo(cx - 0.38 * s, cy - 0.64 * s, cx - 0.75 * s, cy - 0.3 * s, cx - 0.93 * s, cy + 0.4 * s);
  g.fill();
  g.strokeStyle = 'rgba(190,140,100,.22)'; g.lineWidth = 0.02 * s;
  for (let i = 0; i < 7; i++) {
    g.beginPath(); g.moveTo(cx - 0.2 * s + i * 0.02 * s, cy - 0.95 * s);
    g.bezierCurveTo(cx - 0.7 * s + i * 0.12 * s, cy - 0.9 * s, cx - 0.85 * s + i * 0.2 * s, cy - 0.5 * s, cx - 0.9 * s + i * 0.26 * s, cy - 0.1 * s); g.stroke();
  }
  g.fillStyle = hair;
  for (const sx of [-1, 1]) {
    g.beginPath();
    g.moveTo(cx + sx * 0.88 * s, cy + 0.15 * s);
    g.bezierCurveTo(cx + sx * 1.02 * s, cy + 0.8 * s, cx + sx * 1.25 * s, cy + 1.4 * s, cx + sx * 1.15 * s, cy + 2.1 * s);
    g.lineTo(cx + sx * 0.7 * s, cy + 1.95 * s);
    g.bezierCurveTo(cx + sx * 0.84 * s, cy + 1.3 * s, cx + sx * 0.72 * s, cy + 0.7 * s, cx + sx * 0.88 * s, cy + 0.15 * s);
    g.fill();
  }

  // small gold earrings, drawn last so the hair does not hide them
  g.fillStyle = '#e6bf62';
  for (const sx of [-1, 1]) { g.beginPath(); g.arc(cx + sx * 0.84 * s, cy + 0.3 * s, 0.035 * s, 0, 7); g.fill(); }
  }
  g.restore();
}


/* ---------------------------------------------------------------- invented people */
// Fictional names and looks. Each run gets fresh document numbers so two demo users never collide.
const PEOPLE = {
  F: [
    { surname: 'RAMSARAN', given: 'ANIKA MARISSA', dob: '1994-04-12', skin: ['#f0c3a0', '#d79c74', '#a8704f'], hair: '#1d130e', hair2: '#46291b', shirt: '#2f4f7f' },
    { surname: 'JOSEPH', given: 'KERI-ANN NICOLE', dob: '1989-11-03', skin: ['#a8714d', '#7d4f33', '#57351f'], hair: '#120c08', hair2: '#2c1c12', shirt: '#7a2f4f' },
  ],
  M: [
    { surname: 'BAPTISTE', given: 'MARCUS JEROME', dob: '1987-02-21', skin: ['#9c6a48', '#744a30', '#4f311d'], hair: '#0d0806', hair2: '#1f140d', shirt: '#2b4a3a', beard: true },
    { surname: 'SINGH', given: 'DEVON RAVI', dob: '1996-08-09', skin: ['#e0b08a', '#c08660', '#8f5e40'], hair: '#16100c', hair2: '#3a281c', shirt: '#3a3f5c' },
  ],
};
const digits = (n) => Array.from({ length: n }, () => (Math.random() * 10) | 0).join('');

/** sex is 'F', 'M' or anything else for random. The same persona is used for the selfie and every document. */
export function makePersona(sex) {
  const sx = sex === 'F' || sex === 'M' ? sex : Math.random() < 0.5 ? 'F' : 'M';
  const list = PEOPLE[sx];
  const p = list[(Math.random() * list.length) | 0];
  const n = digits(7);
  return { ...p, sex: sx, idNumber: `${p.dob.slice(2, 4)}${p.dob.slice(5, 7)}-${n.slice(0, 3)}-${n.slice(3)}`, permitNumber: `DP${digits(6)}`, passportNumber: `TA${digits(7)}`, expiry: EXPIRY, permitExpiry: PERMIT_EXPIRY, seed: (Math.random() * 1e9) | 0 };
}
const look = (p, extra = {}) => ({ sex: p.sex, skin: p.skin, hair: p.hair, hair2: p.hair2, shirt: p.shirt, beard: p.beard, ...extra });
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const human = (iso) => `${iso.slice(8, 10)} ${MON[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;
const yymmdd = (iso) => iso.slice(2, 4) + iso.slice(5, 7) + iso.slice(8, 10);
/** ICAO 9303 check digit (weights 7, 3, 1). */
function check(str) {
  const v = (ch) => (ch === '<' ? 0 : /\d/.test(ch) ? +ch : ch.charCodeAt(0) - 55);
  return String([...str].reduce((a, ch, i) => a + v(ch) * [7, 3, 1][i % 3], 0) % 10);
}
const fill = (str, n) => (str + '<'.repeat(n)).slice(0, n);
const mrzName = (p, n) => fill(`${p.surname.replace(/[^A-Z]/g, '<')}<<${p.given.replace(/[^A-Z]/g, '<').replace(/ /g, '<')}`, n);
const ISSUE = '2024-02-03', EXPIRY = '2034-02-02', PERMIT_EXPIRY = '2029-02-02';

/** A selfie from a front camera: soft room behind, warm light from a window, a little noise. */
function selfie(p) {
  const W = 900, H = 1200;
  const c = canvas(W, H), g = c.getContext('2d');
  const wall = g.createLinearGradient(0, 0, W, H);
  wall.addColorStop(0, '#d8c7b0'); wall.addColorStop(0.55, '#b9a58c'); wall.addColorStop(1, '#8f7d68');
  g.fillStyle = wall; g.fillRect(0, 0, W, H);
  const r = rng(p.seed);
  const blurOk = 'filter' in g;
  if (blurOk) g.filter = 'blur(22px)';
  g.fillStyle = 'rgba(255,248,230,.85)'; g.fillRect(60, 80, 230, 360); // a window, out of focus
  g.fillStyle = 'rgba(70,90,110,.55)'; g.fillRect(560, 60, 260, 520); // a bookshelf
  for (let i = 0; i < 14; i++) { g.fillStyle = `hsla(${r() * 360 | 0},35%,${40 + r() * 25}%,.55)`; g.fillRect(575 + (i % 4) * 62, 80 + ((i / 4) | 0) * 125, 46, 95); }
  for (let i = 0; i < 9; i++) { g.fillStyle = `rgba(255,236,190,${0.18 + r() * 0.2})`; g.beginPath(); g.arc(r() * W, 120 + r() * 500, 22 + r() * 34, 0, 7); g.fill(); }
  if (blurOk) g.filter = 'none';
  const light = g.createRadialGradient(150, 200, 40, 150, 200, 900);
  light.addColorStop(0, 'rgba(255,238,200,.5)'); light.addColorStop(1, 'rgba(255,238,200,0)');
  g.fillStyle = light; g.fillRect(0, 0, W, H);
  drawPerson(g, 450, 560, 255, look(p, { smile: true }));
  const v = g.createRadialGradient(W / 2, H / 2, 300, W / 2, H / 2, 800);
  v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(20,10,0,.42)');
  g.fillStyle = v; g.fillRect(0, 0, W, H);
  g.fillStyle = 'rgba(255,170,90,.06)'; g.fillRect(0, 0, W, H);
  grain(g, W, H, 14, 5);
  return c;
}

const TEAL = '#0e5c63', INK = '#142126';

function guilloche(g, W, H, color, seed) {
  const r = rng(seed);
  g.save(); g.strokeStyle = color; g.lineWidth = 1;
  for (let k = 0; k < 26; k++) {
    g.beginPath();
    const ph = r() * 6, amp = 14 + r() * 22, fq = 0.008 + r() * 0.01;
    for (let x = 0; x <= W; x += 6) {
      const y = H * (k / 26) + Math.sin(x * fq + ph) * amp + Math.sin(x * fq * 2.7 + ph) * 6;
      x ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.stroke();
  }
  g.restore();
}

function hologram(g, x, y, rx, ry) {
  g.save();
  const h = g.createLinearGradient(x - rx, y - ry, x + rx, y + ry);
  ['#ff9bd8', '#ffe29a', '#9bf0c8', '#9bc8ff', '#d49bff'].forEach((col, i, a) => h.addColorStop(i / (a.length - 1), col));
  g.globalAlpha = 0.72; g.fillStyle = h; g.beginPath(); g.ellipse(x, y, rx, ry, -0.2, 0, 7); g.fill();
  g.globalAlpha = 0.55; g.strokeStyle = '#fff'; g.lineWidth = 2;
  for (let i = 1; i < 5; i++) { g.beginPath(); g.ellipse(x, y, rx * i / 5, ry * i / 5, -0.2, 0, 7); g.stroke(); }
  g.restore();
}

function specimenMark(g, W, H) {
  g.save(); g.translate(W / 2, H / 2); g.rotate(-0.38);
  g.font = '800 92px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = 'rgba(190,30,45,.16)'; g.fillText('SPECIMEN', 0, 0);
  g.restore();
}

function cardFront(p) {
  const W = 1011, H = 638;
  const c = canvas(W, H), g = c.getContext('2d');
  const bg = g.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#eaf3f1'); bg.addColorStop(0.5, '#f7f2e6'); bg.addColorStop(1, '#e3eef0');
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  guilloche(g, W, H, 'rgba(14,92,99,.13)', 3);
  const hd = g.createLinearGradient(0, 0, W, 0);
  hd.addColorStop(0, TEAL); hd.addColorStop(1, '#17323a');
  g.fillStyle = hd; g.fillRect(0, 0, W, 104);
  g.fillStyle = '#d6293b'; g.fillRect(0, 104, W, 8);
  g.fillStyle = '#fff'; g.font = '800 31px system-ui, sans-serif'; g.textBaseline = 'alphabetic';
  g.fillText('NATIONAL IDENTITY CARD', 128, 52);
  g.font = '600 18px system-ui, sans-serif'; g.fillStyle = 'rgba(255,255,255,.78)';
  g.fillText('SPECIMEN FOR DEMONSTRATION · NOT A VALID DOCUMENT', 128, 82);
  g.fillStyle = 'rgba(255,255,255,.14)'; g.beginPath(); g.arc(64, 54, 36, 0, 7); g.fill();
  g.strokeStyle = '#fff'; g.lineWidth = 3; g.beginPath(); g.arc(64, 54, 24, 0, 7); g.moveTo(64, 30); g.lineTo(64, 78); g.moveTo(40, 54); g.lineTo(88, 54); g.stroke();

  // photo
  g.save();
  g.fillStyle = '#fff'; g.fillRect(44, 140, 292, 380);
  g.beginPath(); g.rect(52, 148, 276, 364); g.clip();
  const pbg = g.createLinearGradient(0, 148, 0, 512); pbg.addColorStop(0, '#9fb8c9'); pbg.addColorStop(1, '#c6d6e0');
  g.fillStyle = pbg; g.fillRect(52, 148, 276, 364);
  drawPerson(g, 190, 306, 98, look(p));
  g.restore();
  g.strokeStyle = 'rgba(0,0,0,.25)'; g.lineWidth = 2; g.strokeRect(44, 140, 292, 380);

  // fields
  const field = (label, value, x, y, big) => {
    g.fillStyle = '#5b6b70'; g.font = '700 14px system-ui, sans-serif'; g.fillText(label, x, y);
    g.fillStyle = INK; g.font = `${big ? 800 : 700} ${big ? 38 : 27}px ui-monospace, Menlo, monospace`; g.fillText(value, x, y + (big ? 40 : 31));
  };
  field('SURNAME', p.surname, 372, 164, true);
  field('GIVEN NAMES', p.given, 372, 244);
  field('DATE OF BIRTH', human(p.dob), 372, 318);
  field('SEX', p.sex, 610, 318);
  field('NATIONALITY', 'TTO', 730, 318);
  field('CARD NUMBER', p.idNumber, 372, 392);
  field('DATE OF ISSUE', human(ISSUE), 372, 466);
  field('DATE OF EXPIRY', human(EXPIRY), 610, 466);

  // chip
  const chip = g.createLinearGradient(0, 0, 90, 70); chip.addColorStop(0, '#f0d27a'); chip.addColorStop(1, '#b88f2d');
  g.fillStyle = chip; g.beginPath(); g.roundRect(900, 140, 78, 62, 10); g.fill();
  g.strokeStyle = 'rgba(80,50,0,.5)'; g.lineWidth = 1.5;
  g.beginPath(); g.moveTo(900, 171); g.lineTo(978, 171); g.moveTo(939, 140); g.lineTo(939, 202); g.stroke();

  // ghost portrait and hologram
  g.save(); g.globalAlpha = 0.22; g.beginPath(); g.rect(846, 392, 130, 170); g.clip();
  g.fillStyle = '#7d93a1'; g.fillRect(846, 392, 130, 170); drawPerson(g, 911, 466, 46, look(p)); g.restore();
  hologram(g, 880, 255, 52, 40);

  // signature
  g.strokeStyle = '#1d2c6b'; g.lineWidth = 3; g.beginPath();
  g.moveTo(372, 580); g.bezierCurveTo(400, 540, 430, 600, 460, 560); g.bezierCurveTo(490, 530, 500, 600, 540, 566);
  g.bezierCurveTo(570, 545, 590, 590, 640, 560); g.stroke();
  g.fillStyle = '#5b6b70'; g.font = '700 12px system-ui, sans-serif'; g.fillText('HOLDER’S SIGNATURE', 372, 612);
  specimenMark(g, W, H);
  grain(g, W, H, 7, 21);
  return c;
}

function cardBack(p) {
  const W = 1011, H = 638;
  const c = canvas(W, H), g = c.getContext('2d');
  const bg = g.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#e6efee'); bg.addColorStop(1, '#f5efe0');
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  guilloche(g, W, H, 'rgba(14,92,99,.12)', 8);
  g.fillStyle = '#16222a'; g.fillRect(0, 38, W, 86);
  g.fillStyle = '#5b6b70'; g.font = '700 14px system-ui, sans-serif';
  g.fillText('ADDRESS', 48, 172);
  g.fillStyle = INK; g.font = '700 25px ui-monospace, Menlo, monospace';
  g.fillText('14 SAMPLE AVENUE', 48, 206); g.fillText('SPECIMEN VILLAGE', 48, 240);
  g.fillStyle = '#5b6b70'; g.font = '700 14px system-ui, sans-serif'; g.fillText('PLACE OF BIRTH', 48, 292);
  g.fillStyle = INK; g.font = '700 25px ui-monospace, Menlo, monospace'; g.fillText('DEMO CITY', 48, 326);
  g.fillStyle = '#5b6b70'; g.font = '700 14px system-ui, sans-serif'; g.fillText('ISSUING AUTHORITY', 420, 292);
  g.fillStyle = INK; g.font = '700 25px ui-monospace, Menlo, monospace'; g.fillText('DEMO REGISTRY', 420, 326);
  // barcode
  const r = rng(77); let x = 48;
  g.fillStyle = '#111';
  while (x < 620) { const w = 2 + ((r() * 4) | 0); if (r() > 0.38) g.fillRect(x, 360, w, 92); x += w + 2; }
  g.fillStyle = '#16222a'; g.font = '600 15px ui-monospace, Menlo, monospace'; g.fillText(`${p.idNumber}  ·  SPECIMEN`, 48, 476);
  hologram(g, 850, 220, 80, 58);
  // machine readable lines
  g.fillStyle = 'rgba(255,255,255,.7)'; g.fillRect(0, 508, W, 130);
  g.fillStyle = '#111'; g.font = '700 33px ui-monospace, Menlo, monospace';
  const num = p.idNumber.replace(/-/g, '');
  const l1 = fill(`IDTTO${num}${check(num)}`, 30);
  const b = yymmdd(p.dob), e = yymmdd(EXPIRY);
  const l2a = `${b}${check(b)}${p.sex}${e}${check(e)}TTO`;
  const l2 = fill(l2a, 29) + check(l1.slice(5, 30) + l2a.slice(0, 7) + l2a.slice(8, 15));
  [l1, l2, mrzName(p, 30)].forEach((t, i) => g.fillText(t, 36, 548 + i * 38));
  specimenMark(g, W, H);
  grain(g, W, H, 7, 22);
  return c;
}


const MAROON = '#6d1a2a';

/** A driver's permit: warm cream card, maroon band, photo on the left, licence classes. */
function permitFront(p) {
  const W = 1011, H = 638;
  const c = canvas(W, H), g = c.getContext('2d');
  const bg = g.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#fbf1e2'); bg.addColorStop(1, '#f1e4ef');
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  guilloche(g, W, H, 'rgba(109,26,42,.10)', p.seed % 97);
  g.fillStyle = MAROON; g.fillRect(0, 0, W, 96);
  g.fillStyle = '#f2c14e'; g.fillRect(0, 96, W, 6);
  g.fillStyle = '#fff'; g.font = '800 34px system-ui, sans-serif'; g.fillText('DRIVER’S PERMIT', 40, 52);
  g.font = '600 16px system-ui, sans-serif'; g.fillStyle = 'rgba(255,255,255,.8)'; g.fillText('SPECIMEN FOR DEMONSTRATION · NOT A VALID DOCUMENT', 40, 80);
  g.fillStyle = '#f2c14e'; g.font = '800 30px system-ui, sans-serif'; g.textAlign = 'right'; g.fillText('TT', W - 40, 58); g.textAlign = 'left';

  // photo
  g.save();
  g.fillStyle = '#fff'; g.fillRect(40, 130, 250, 320);
  g.beginPath(); g.rect(47, 137, 236, 306); g.clip();
  const pbg = g.createLinearGradient(0, 137, 0, 443); pbg.addColorStop(0, '#d9dde2'); pbg.addColorStop(1, '#eef0f2');
  g.fillStyle = pbg; g.fillRect(47, 137, 236, 306);
  drawPerson(g, 165, 272, 84, look(p));
  g.restore();
  g.strokeStyle = 'rgba(0,0,0,.25)'; g.lineWidth = 2; g.strokeRect(40, 130, 250, 320);

  const f = (n, label, value, x, y, size = 25) => {
    g.fillStyle = MAROON; g.font = '800 13px system-ui, sans-serif'; g.fillText(`${n}. ${label}`, x, y);
    g.fillStyle = INK; g.font = `700 ${size}px ui-monospace, Menlo, monospace`; g.fillText(value, x, y + size + 4);
  };
  f(1, 'SURNAME', p.surname, 320, 140, 32);
  f(2, 'GIVEN NAMES', p.given, 320, 214);
  f(3, 'DATE OF BIRTH', human(p.dob), 320, 282);
  f(4, 'SEX', p.sex, 600, 282);
  f(5, 'PERMIT NO.', p.permitNumber, 320, 350);
  f(6, 'CLASSES', '1  2  3', 600, 350);
  f(7, 'ISSUED', human(ISSUE), 320, 418);
  f(8, 'EXPIRES', human(PERMIT_EXPIRY), 600, 418);
  hologram(g, 900, 200, 58, 44);
  // class pictograms
  g.strokeStyle = MAROON; g.lineWidth = 3;
  [[820, 300], [900, 300]].forEach(([x, y], i) => { g.strokeRect(x, y, 66, 44); g.beginPath(); g.arc(x + 16, y + 44, 8, 0, 7); g.arc(x + 50, y + 44, 8, 0, 7); g.stroke(); if (i) { g.beginPath(); g.moveTo(x + 66, y + 10); g.lineTo(x + 76, y + 10); g.stroke(); } });
  g.strokeStyle = '#1d2c6b'; g.lineWidth = 3; g.beginPath();
  g.moveTo(330, 560); g.bezierCurveTo(360, 520, 390, 590, 430, 545); g.bezierCurveTo(470, 510, 480, 585, 530, 550); g.stroke();
  g.fillStyle = '#6a5a60'; g.font = '700 12px system-ui, sans-serif'; g.fillText('9. SIGNATURE', 330, 600);
  g.fillStyle = 'rgba(0,0,0,.05)'; g.fillRect(40, 470, 250, 130);
  g.save(); g.globalAlpha = 0.2; g.beginPath(); g.rect(120, 478, 90, 114); g.clip(); drawPerson(g, 165, 525, 30, look(p)); g.restore();
  specimenMark(g, W, H);
  grain(g, W, H, 7, p.seed % 50);
  return c;
}

function permitBack(p) {
  const W = 1011, H = 638;
  const c = canvas(W, H), g = c.getContext('2d');
  g.fillStyle = '#f7eee6'; g.fillRect(0, 0, W, H);
  guilloche(g, W, H, 'rgba(109,26,42,.09)', 31);
  g.fillStyle = MAROON; g.font = '800 18px system-ui, sans-serif'; g.fillText('VEHICLE CLASSES', 40, 56);
  const rows = [['1', 'Motor cycles', '03 FEB 2024'], ['2', 'Light motor vehicles', '03 FEB 2024'], ['3', 'Light motor vehicles (auto)', '03 FEB 2024'], ['4', 'Heavy motor vehicles', '—'], ['5', 'Articulated vehicles', '—']];
  g.font = '700 20px ui-monospace, Menlo, monospace';
  rows.forEach((r, i) => {
    const y = 96 + i * 46;
    g.fillStyle = i % 2 ? 'rgba(109,26,42,.05)' : 'rgba(109,26,42,.1)'; g.fillRect(40, y - 28, 620, 40);
    g.fillStyle = INK; g.fillText(r[0], 56, y); g.fillText(r[1], 110, y); g.fillText(r[2], 470, y);
  });
  g.fillStyle = MAROON; g.font = '800 13px system-ui, sans-serif'; g.fillText('RESTRICTIONS', 700, 72);
  g.fillStyle = INK; g.font = '700 22px ui-monospace, Menlo, monospace'; g.fillText('NONE', 700, 104);
  hologram(g, 860, 190, 60, 46);
  const r = rng(p.seed); let x = 40;
  g.fillStyle = '#111';
  while (x < 960) { const w = 2 + ((r() * 4) | 0); if (r() > 0.4) g.fillRect(x, 380, w, 110); x += w + 2; }
  g.fillStyle = INK; g.font = '600 16px ui-monospace, Menlo, monospace'; g.fillText(`${p.permitNumber}  ·  ${p.surname}  ·  SPECIMEN`, 40, 520);
  g.fillStyle = '#6a5a60'; g.font = '600 13px system-ui, sans-serif'; g.fillText('ISSUED BY DEMO LICENSING OFFICE · THIS IS NOT A REAL PERMIT', 40, 600);
  specimenMark(g, W, H);
  grain(g, W, H, 7, 33);
  return c;
}

/** A passport photo page (TD3 size), with the facing page of the open booklet beside it. */
function passportPage(p) {
  const W = 1250, H = 880;
  const c = canvas(W, H), g = c.getContext('2d');
  const bg = g.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#eef2f8'); bg.addColorStop(0.5, '#f6f0f6'); bg.addColorStop(1, '#eaf3ee');
  g.fillStyle = bg; g.fillRect(0, 0, W, H);
  guilloche(g, W, H, 'rgba(40,60,120,.10)', 55);
  g.fillStyle = '#1d2b55'; g.font = '800 30px system-ui, sans-serif'; g.fillText('PASSPORT', 60, 70);
  g.font = '600 17px system-ui, sans-serif'; g.fillStyle = '#4a5677'; g.fillText('SPECIMEN FOR DEMONSTRATION · NOT A VALID DOCUMENT', 60, 100);
  g.save();
  g.fillStyle = '#fff'; g.fillRect(60, 140, 330, 420);
  g.beginPath(); g.rect(68, 148, 314, 404); g.clip();
  const pbg = g.createLinearGradient(0, 148, 0, 552); pbg.addColorStop(0, '#e4e8ee'); pbg.addColorStop(1, '#f3f5f8');
  g.fillStyle = pbg; g.fillRect(68, 148, 314, 404);
  drawPerson(g, 225, 330, 110, look(p));
  g.restore();
  g.strokeStyle = 'rgba(0,0,0,.25)'; g.lineWidth = 2; g.strokeRect(60, 140, 330, 420);
  const f = (label, value, x, y, size = 27) => {
    g.fillStyle = '#4a5677'; g.font = '700 14px system-ui, sans-serif'; g.fillText(label, x, y);
    g.fillStyle = INK; g.font = `700 ${size}px ui-monospace, Menlo, monospace`; g.fillText(value, x, y + size + 4);
  };
  f('TYPE', 'P', 430, 150); f('CODE', 'TTO', 540, 150); f('PASSPORT NO.', p.passportNumber, 700, 150);
  f('SURNAME', p.surname, 430, 222, 32);
  f('GIVEN NAMES', p.given, 430, 300);
  f('NATIONALITY', 'TRINIDAD AND TOBAGO (DEMO)', 430, 372, 22);
  f('DATE OF BIRTH', human(p.dob), 430, 436); f('SEX', p.sex, 760, 436);
  f('PLACE OF BIRTH', 'DEMO CITY', 430, 506);
  f('DATE OF ISSUE', human(ISSUE), 430, 576); f('DATE OF EXPIRY', human(EXPIRY), 760, 576);
  f('AUTHORITY', 'DEMO PASSPORT OFFICE', 430, 646, 22);
  hologram(g, 1100, 300, 70, 54);
  g.save(); g.globalAlpha = 0.2; g.beginPath(); g.rect(1040, 470, 140, 180); g.clip(); drawPerson(g, 1110, 548, 50, look(p)); g.restore();
  // machine readable zone, 2 x 44
  g.fillStyle = 'rgba(255,255,255,.75)'; g.fillRect(0, 730, W, 150);
  const b = yymmdd(p.dob), e = yymmdd(EXPIRY);
  const num = fill(p.passportNumber, 9);
  const l1 = fill(`P<TTO${mrzName(p, 39)}`, 44);
  const body = `${num}${check(num)}TTO${b}${check(b)}${p.sex}${e}${check(e)}`;
  const pers = fill('', 14);
  const l2 = `${body}${pers}${check(pers)}${check(num + check(num) + b + check(b) + e + check(e) + pers + check(pers))}`;
  g.fillStyle = '#111'; g.font = '700 36px ui-monospace, Menlo, monospace';
  [l1, l2].forEach((t, i) => g.fillText(t, 36, 790 + i * 50));
  specimenMark(g, W, H);
  grain(g, W, H, 7, 61);
  return c;
}

/** The card photographed on a desk, a little off square, with a soft shadow and window glare. */
function onDesk(card, angle, o = {}) {
  const rad = o.radius ?? 34;
  const W = 1200, H = 800;
  const c = canvas(W, H), g = c.getContext('2d');
  const desk = g.createLinearGradient(0, 0, W, H);
  desk.addColorStop(0, '#2a2f36'); desk.addColorStop(1, '#171a1f');
  g.fillStyle = desk; g.fillRect(0, 0, W, H);
  const r = rng(4);
  g.globalAlpha = 0.06;
  for (let i = 0; i < 90; i++) { g.fillStyle = '#fff'; g.fillRect(0, r() * H, W, 1 + r() * 2); }
  g.globalAlpha = 1;
  g.save();
  g.translate(W / 2, H / 2); g.rotate(angle);
  g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = 40; g.shadowOffsetY = 18;
  const w = o.width ?? 960, h = (card.height / card.width) * w;
  if (o.booklet) {
    // the navy cover peeking out around the open page
    g.fillStyle = '#16244a'; g.beginPath(); g.roundRect(-w / 2 - 14, -h / 2 - 14, w + 28, h + 28, 18); g.fill();
    g.shadowColor = 'transparent';
  }
  g.beginPath(); g.roundRect(-w / 2, -h / 2, w, h, rad); g.fillStyle = '#fff'; g.fill();
  g.shadowColor = 'transparent';
  g.save(); g.beginPath(); g.roundRect(-w / 2, -h / 2, w, h, rad); g.clip();
  g.drawImage(card, -w / 2, -h / 2, w, h);
  const glare = g.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
  glare.addColorStop(0, 'rgba(255,255,255,0)'); glare.addColorStop(0.42, 'rgba(255,255,255,0)'); glare.addColorStop(0.5, 'rgba(255,255,255,.17)'); glare.addColorStop(0.58, 'rgba(255,255,255,0)');
  g.fillStyle = glare; g.fillRect(-w / 2, -h / 2, w, h);
  g.restore();
  g.restore();
  grain(g, W, H, 9, 9);
  return c;
}

/**
 * kind is 'front', 'back' or 'selfie'. docType is 'national_id', 'permit' or 'passport'.
 * Pass the same persona for every picture in one verification so the selfie matches the ID photo.
 * Returns a JPEG Blob.
 */
export function samplePicture(kind, docType = 'national_id', persona = makePersona()) {
  let c;
  if (kind === 'selfie') c = selfie(persona);
  else if (docType === 'passport') c = onDesk(passportPage(persona), -0.02, { radius: 8, width: 1000, booklet: true });
  else if (docType === 'permit') c = onDesk(kind === 'back' ? permitBack(persona) : permitFront(persona), kind === 'back' ? 0.02 : -0.03);
  else c = onDesk(kind === 'back' ? cardBack(persona) : cardFront(persona), kind === 'back' ? 0.018 : -0.025);
  return toBlob(c, 0.9);
}
