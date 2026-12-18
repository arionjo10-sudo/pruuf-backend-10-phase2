// Small API client shared by the citizen app and the staff console. No framework, no build step.
export class ApiError extends Error {
  constructor(status, body) {
    const e = body?.error ?? {};
    super(e.message || 'Something went wrong. Please try again.');
    this.status = status;
    this.code = e.code || 'UNKNOWN';
    this.extra = e;
    this.retryAfter = e.retryAfter;
  }
}

export async function api(method, path, { token, json, form, raw, headers: extra } = {}) {
  const headers = { ...(extra || {}) };
  if (token) headers.authorization = `Bearer ${token}`;
  if (json) headers['content-type'] = 'application/json';
  let res;
  try {
    res = await fetch(path, { method, headers, body: json ? JSON.stringify(json) : form });
  } catch {
    throw new ApiError(0, { error: { code: 'NETWORK', message: 'Cannot reach the server. Check your connection.' } });
  }
  if (raw && res.ok) return res;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new ApiError(res.status, body);
    const ra = res.headers.get('retry-after');
    if (ra) err.retryAfter = Number(ra);
    throw err;
  }
  return body;
}

/** Multipart upload with progress, for photos on slow connections. Same errors as api(). */
export function apiUpload(path, { token, form, onProgress } = {}) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', path);
    if (token) x.setRequestHeader('authorization', `Bearer ${token}`);
    x.timeout = 120_000;
    x.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    const net = () => reject(new ApiError(0, { error: { code: 'NETWORK', message: 'Cannot reach the server. Check your connection.' } }));
    x.onerror = net;
    x.ontimeout = net;
    x.onload = () => {
      let body = {};
      try { body = JSON.parse(x.responseText || '{}'); } catch {}
      if (x.status >= 200 && x.status < 300) return resolve(body);
      const err = new ApiError(x.status, body);
      const ra = x.getResponseHeader('retry-after');
      if (ra) err.retryAfter = Number(ra);
      reject(err);
    };
    x.send(form);
  });
}

// ---- WebAuthn helpers: the server returns JSON options, the browser wants ArrayBuffers ----
const b64uToBuf = (s) => {
  const p = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(p);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0)).buffer;
};
const bufToB64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export const passkeysSupported = () => !!(window.PublicKeyCredential && navigator.credentials && window.isSecureContext);

export async function createPasskey(opts) {
  const publicKey = {
    ...opts,
    challenge: b64uToBuf(opts.challenge),
    user: { ...opts.user, id: b64uToBuf(opts.user.id) },
    excludeCredentials: (opts.excludeCredentials ?? []).map((c) => ({ ...c, id: b64uToBuf(c.id) })),
  };
  const cred = await navigator.credentials.create({ publicKey });
  if (!cred) throw new Error('cancelled');
  return {
    id: cred.id,
    rawId: bufToB64u(cred.rawId),
    type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment ?? undefined,
    clientExtensionResults: cred.getClientExtensionResults?.() ?? {},
    response: {
      clientDataJSON: bufToB64u(cred.response.clientDataJSON),
      attestationObject: bufToB64u(cred.response.attestationObject),
      transports: cred.response.getTransports?.() ?? [],
    },
  };
}

export async function usePasskey(opts) {
  const publicKey = {
    ...opts,
    challenge: b64uToBuf(opts.challenge),
    allowCredentials: (opts.allowCredentials ?? []).map((c) => ({ ...c, id: b64uToBuf(c.id) })),
  };
  const cred = await navigator.credentials.get({ publicKey });
  if (!cred) throw new Error('cancelled');
  return {
    id: cred.id,
    rawId: bufToB64u(cred.rawId),
    type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment ?? undefined,
    clientExtensionResults: cred.getClientExtensionResults?.() ?? {},
    response: {
      clientDataJSON: bufToB64u(cred.response.clientDataJSON),
      authenticatorData: bufToB64u(cred.response.authenticatorData),
      signature: bufToB64u(cred.response.signature),
      userHandle: cred.response.userHandle ? bufToB64u(cred.response.userHandle) : undefined,
    },
  };
}

// ---- Images: shrink phone photos in the browser so uploads stay well under the 8 MB limit ----
export async function toJpeg(file, maxSide = 1600, quality = 0.85) {
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) return file; // let the server decide (it checks the real bytes)
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((ok) => c.toBlob((b) => ok(b || file), 'image/jpeg', quality));
}
