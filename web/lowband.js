// Helps people on weak connections and low-end cameras: smaller uploads, a quick photo check before sending,
// and retries that wait for signal instead of failing the attempt. Everything here runs in the browser.

/** True on a data-saver setting or a slow network, when the browser tells us. Unknown counts as not slow. */
export function connectionIsSlow() {
  const c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  if (!c) return false;
  return !!c.saveData || ['slow-2g', '2g', '3g'].includes(c.effectiveType);
}

const LIMITS = {
  // longest side in pixels, starting JPEG quality, size to aim under
  document: { normal: [1600, 0.85, 700_000], slow: [1280, 0.75, 350_000] },
  selfie: { normal: [1080, 0.85, 400_000], slow: [800, 0.72, 200_000] },
};

async function decode(blob) {
  try { return await createImageBitmap(blob); } catch { return null; }
}
const toBlob = (c, q) => new Promise((ok) => c.toBlob((b) => ok(b), 'image/jpeg', q));

/**
 * Shrinks a photo for upload. Steps the quality down until it fits the size aimed for, but never below 0.5,
 * so a document stays readable. Returns the original file if the browser cannot decode it (the server checks it).
 */
export async function preparePhoto(file, kind, slow = connectionIsSlow()) {
  const bmp = await decode(file);
  if (!bmp) return { blob: file, width: 0, height: 0, bytes: file.size, original: file.size };
  const [maxSide, q0, target] = LIMITS[kind === 'selfie' ? 'selfie' : 'document'][slow ? 'slow' : 'normal'];
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  let q = q0, blob = await toBlob(c, q);
  while (blob && blob.size > target && q > 0.5) { q = Math.max(0.5, q - 0.08); blob = await toBlob(c, q); }
  blob = blob || file;
  return { blob, width: c.width, height: c.height, bytes: blob.size, original: file.size };
}

/**
 * A quick look at the photo before it is sent: too dark, too bright or glare, blurry, or too small to read.
 * Thresholds are deliberately loose, so it only speaks up when a retake would clearly help. It never blocks.
 */
export async function checkPhoto(blob, kind) {
  const bmp = await decode(blob);
  if (!bmp) return [];
  const W = 240, k = W / Math.max(bmp.width, bmp.height);
  const w = Math.max(16, Math.round(bmp.width * k)), h = Math.max(16, Math.round(bmp.height * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0, w, h);
  const d = g.getImageData(0, 0, w, h).data;
  const lum = new Float32Array(w * h);
  let sum = 0, hot = 0;
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const y = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    lum[p] = y; sum += y;
    if (y > 248) hot++;
  }
  const mean = sum / lum.length;
  // Sharpness: variance of a 3x3 Laplacian. Low variance means few edges, usually camera shake or focus.
  let ls = 0, ls2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const p = y * w + x;
    const v = 4 * lum[p] - lum[p - 1] - lum[p + 1] - lum[p - w] - lum[p + w];
    ls += v; ls2 += v * v; n++;
  }
  const sharp = n ? ls2 / n - (ls / n) ** 2 : 0;
  const issues = [];
  if (mean < 55) issues.push('dark');
  if (mean > 225 || hot / lum.length > (kind === 'selfie' ? 0.2 : 0.08)) issues.push('glare');
  if (sharp < 35) issues.push('blurry');
  if (Math.max(bmp.width, bmp.height) < 640) issues.push('small');
  return issues;
}

export const PHOTO_TIPS = {
  dark: 'It looks too dark. Move near a window or turn on a light.',
  glare: kind => (kind === 'selfie' ? 'Part of the photo is washed out. Turn away from bright light behind you.' : 'There is glare on the card. Tilt it slightly away from the light.'),
  blurry: 'It looks blurry. Hold the phone still, or rest it on something, and tap to focus.',
  small: 'The photo is very small. Move closer so the card fills the frame.',
};
export const tipFor = (issue, kind) => (typeof PHOTO_TIPS[issue] === 'function' ? PHOTO_TIPS[issue](kind) : PHOTO_TIPS[issue]);

const transient = (e) => e && (e.status === 0 || e.status === 408 || e.status === 429 || e.status >= 500);
const waitOnline = () => (navigator.onLine === false ? new Promise((ok) => addEventListener('online', ok, { once: true })) : Promise.resolve());
const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));

/**
 * Runs fn, retrying only connection problems and server hiccups (never a refusal like a bad photo).
 * Waits for the browser to come back online before each retry. The server accepts the same photo twice,
 * so a retry after a lost response is safe.
 */
export async function withRetry(fn, { tries = 4, onRetry } = {}) {
  for (let n = 1; ; n++) {
    try { return await fn(); }
    catch (e) {
      if (!transient(e) || n >= tries) throw e;
      onRetry?.(n, tries - 1, e);
      await waitOnline();
      await pause(Math.min(8000, 1000 * 2 ** (n - 1)) + Math.random() * 400);
    }
  }
}

export const kb = (b) => (b >= 1_000_000 ? `${(b / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1000))} KB`);
