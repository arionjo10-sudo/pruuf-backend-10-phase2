import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

export const sha256Hex = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

/** Constant-time string comparison that tolerates different lengths. */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) {
    timingSafeEqual(ba, ba);
    return false;
  }
  return timingSafeEqual(ba, bb);
}

/** Deterministic JSON with sorted keys, used wherever a hash must survive a jsonb round trip. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
}

/**
 * All keys are derived from one master key with HKDF, one per purpose, so a leak of
 * (say) the phone-lookup key does not expose the encryption key.
 */
export class Keys {
  private cache = new Map<string, Buffer>();
  constructor(private master: Buffer) {
    if (master.length !== 32) throw new Error('master key must be 32 bytes');
  }
  derive(label: string): Buffer {
    let k = this.cache.get(label);
    if (!k) {
      k = Buffer.from(hkdfSync('sha256', this.master, Buffer.alloc(0), `pruuf:${label}`, 32));
      this.cache.set(label, k);
    }
    return k;
  }
  hmac(label: string, data: string): string {
    return createHmac('sha256', this.derive(`hmac:${label}`)).update(data).digest('hex');
  }
  secretHex(label: string): string {
    return this.derive(`secret:${label}`).toString('hex');
  }
  /** AES-256-GCM. Output "v1.<iv>.<tag>.<ciphertext>" (base64url). */
  encrypt(plain: string | Buffer, aad = ''): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.derive('enc'), iv);
    c.setAAD(Buffer.from(aad));
    const ct = Buffer.concat([c.update(plain), c.final()]);
    return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
  }
  decrypt(token: string, aad = ''): Buffer {
    const [v, iv, tag, ct] = token.split('.');
    if (v !== 'v1' || !iv || !tag || !ct) throw new Error('unrecognised ciphertext');
    const d = createDecipheriv('aes-256-gcm', this.derive('enc'), Buffer.from(iv, 'base64url'));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]);
  }
  encryptJson(o: unknown, aad = '') {
    return this.encrypt(JSON.stringify(o), aad);
  }
  decryptJson<T>(token: string, aad = ''): T {
    return JSON.parse(this.decrypt(token, aad).toString('utf8')) as T;
  }
}

export function signHmacHex(secret: string, body: string | Buffer): string {
  return createHmac('sha256', secret).update(body).digest('hex');
}
