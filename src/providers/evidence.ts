import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Keys } from '../lib/crypto.js';

/** Raw byte storage. Everything written here is already encrypted. */
export interface RawStore {
  put(key: string, bytes: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  del(key: string): Promise<void>;
}

export class FsRawStore implements RawStore {
  private root: string;
  constructor(root: string) {
    this.root = resolve(root);
  }
  private path(key: string) {
    const p = resolve(join(this.root, key));
    if (!p.startsWith(this.root + '/')) throw new Error('invalid storage key');
    return p;
  }
  async put(key: string, bytes: Buffer) {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, bytes, { mode: 0o600 });
  }
  async get(key: string) {
    return readFile(this.path(key));
  }
  async del(key: string) {
    await rm(this.path(key), { force: true });
  }
}

/** Any S3-compatible bucket (MinIO, DigitalOcean Spaces, AWS). Loaded lazily so the SDK is optional. */
export class S3RawStore implements RawStore {
  private client: any;
  private mod: any;
  constructor(private o: { endpoint?: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string }) {}
  private async sdk() {
    if (!this.client) {
      // @ts-ignore optional dependency, install @aws-sdk/client-s3 when EVIDENCE_STORE=s3
      this.mod = await import('@aws-sdk/client-s3');
      this.client = new this.mod.S3Client({
        region: this.o.region,
        endpoint: this.o.endpoint,
        forcePathStyle: !!this.o.endpoint,
        credentials: { accessKeyId: this.o.accessKeyId, secretAccessKey: this.o.secretAccessKey },
      });
    }
    return { c: this.client, m: this.mod };
  }
  async put(key: string, bytes: Buffer) {
    const { c, m } = await this.sdk();
    await c.send(new m.PutObjectCommand({ Bucket: this.o.bucket, Key: key, Body: bytes, ContentType: 'application/octet-stream' }));
  }
  async get(key: string) {
    const { c, m } = await this.sdk();
    const r = await c.send(new m.GetObjectCommand({ Bucket: this.o.bucket, Key: key }));
    return Buffer.from(await r.Body.transformToByteArray());
  }
  async del(key: string) {
    const { c, m } = await this.sdk();
    await c.send(new m.DeleteObjectCommand({ Bucket: this.o.bucket, Key: key }));
  }
}

/** Encrypts on the way in, decrypts on the way out. Storage keys are random and carry no personal data. */
export class EvidenceVault {
  constructor(private raw: RawStore, private keys: Keys) {}
  async put(bytes: Buffer): Promise<{ key: string }> {
    const key = `ev/${randomUUID()}`;
    await this.raw.put(key, Buffer.from(this.keys.encrypt(bytes, key)));
    return { key };
  }
  async get(key: string): Promise<Buffer> {
    return this.keys.decrypt((await this.raw.get(key)).toString('utf8'), key);
  }
  del(key: string) {
    return this.raw.del(key);
  }
}

export type ImageMime = 'image/jpeg' | 'image/png' | 'image/webp';
/** Decides the type from the bytes, never from the client's header. */
export function sniffImage(b: Buffer): ImageMime | null {
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 12 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
