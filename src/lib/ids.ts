import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32, 256 % 32 == 0 so no modulo bias

/** Opaque, stable user reference. It encodes nothing about the phone, document or device. */
export function newUserId(): string {
  const c = Array.from(randomBytes(12), (b) => ALPHABET[b & 31]).join('');
  return `PRF-${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8, 12)}`;
}
