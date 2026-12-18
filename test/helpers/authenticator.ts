import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';

/** Minimal CBOR encoder for exactly what a "none" attestation needs: maps, byte strings, text, small ints. */
function cbor(v: unknown): Buffer {
  const head = (major: number, n: number) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
  };
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') {
    const b = Buffer.from(v);
    return Buffer.concat([head(3, b.length), b]);
  }
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw new Error('unsupported cbor value');
}

const b64u = (b: Buffer) => b.toString('base64url');
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest();

export interface AuthenticatorOptions {
  rpId?: string;
  origin?: string;
  /** true = a passkey that syncs through a cloud account (multiDevice). false = bound to this device. */
  synced?: boolean;
}

/** A software passkey. Produces real, verifiable WebAuthn responses, so the server's verification is genuinely exercised. */
export class SoftAuthenticator {
  readonly credentialId = randomBytes(32);
  counter = 0;
  private priv: KeyObject;
  private pub: Buffer;
  private rpId: string;
  private origin: string;
  private synced: boolean;

  constructor(o: AuthenticatorOptions = {}) {
    this.rpId = o.rpId ?? 'localhost';
    this.origin = o.origin ?? 'http://localhost:3000';
    this.synced = o.synced ?? false;
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.priv = privateKey;
    this.pub = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  }

  get id() {
    return b64u(this.credentialId);
  }

  private flags(attested: boolean) {
    return 0x01 | 0x04 | (attested ? 0x40 : 0) | (this.synced ? 0x08 | 0x10 : 0);
  }

  private cose(): Buffer {
    // The uncompressed point is the last 65 bytes of the SPKI encoding: 0x04 | X(32) | Y(32).
    const pt = this.pub.subarray(this.pub.length - 65);
    return cbor(new Map<number, number | Buffer>([[1, 2], [3, -7], [-1, 1], [-2, pt.subarray(1, 33)], [-3, pt.subarray(33, 65)]]));
  }

  register(challenge: string, o: { origin?: string } = {}) {
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge, origin: o.origin ?? this.origin, crossOrigin: false }));
    const counter = Buffer.alloc(4);
    const len = Buffer.alloc(2);
    len.writeUInt16BE(this.credentialId.length);
    const authData = Buffer.concat([sha256(this.rpId), Buffer.from([this.flags(true)]), counter, Buffer.alloc(16), len, this.credentialId, this.cose()]);
    const att = cbor(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key' as const,
      response: { clientDataJSON: b64u(clientData), attestationObject: b64u(att), transports: ['internal'] },
      clientExtensionResults: {},
    };
  }

  /** `counter` lets a test forge a replayed or cloned authenticator by passing a stale value. */
  assert(challenge: string, o: { counter?: number; origin?: string } = {}) {
    this.counter = o.counter ?? this.counter + 1;
    const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: o.origin ?? this.origin, crossOrigin: false }));
    const c = Buffer.alloc(4);
    c.writeUInt32BE(this.counter);
    const authData = Buffer.concat([sha256(this.rpId), Buffer.from([this.flags(false)]), c]);
    const signature = sign('sha256', Buffer.concat([authData, sha256(clientData)]), this.priv);
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key' as const,
      response: { authenticatorData: b64u(authData), clientDataJSON: b64u(clientData), signature: b64u(signature) },
      clientExtensionResults: {},
    };
  }
}
