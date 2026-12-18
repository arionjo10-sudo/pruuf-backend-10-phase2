import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keys, canonical, safeEqual } from '../src/lib/crypto.js';
import { MemoryKv, RedisKv, hit, type Kv } from '../src/lib/kv.js';
import { newUserId } from '../src/lib/ids.js';
import { EvidenceVault, FsRawStore, sniffImage } from '../src/providers/evidence.js';
import { makeHarness } from './helpers/harness.js';

describe('crypto', () => {
  const keys = new Keys(randomBytes(32));
  it('round-trips and binds ciphertext to its context (AAD)', () => {
    const t = keys.encrypt('Alex Morgan', 'identity:1');
    expect(keys.decrypt(t, 'identity:1').toString()).toBe('Alex Morgan');
    expect(() => keys.decrypt(t, 'identity:2')).toThrow(); // moved to another record
  });
  it('uses a fresh nonce each time and detects tampering', () => {
    expect(keys.encrypt('x')).not.toBe(keys.encrypt('x'));
    const [v, iv, tag, ct] = keys.encrypt('secret value').split('.');
    const flipped = Buffer.from(ct!, 'base64url');
    flipped[0] ^= 1;
    expect(() => keys.decrypt([v, iv, tag, flipped.toString('base64url')].join('.'))).toThrow();
    expect(() => keys.decrypt('garbage')).toThrow();
  });
  it('cannot be decrypted with a different master key', () => {
    const t = keys.encrypt('x');
    expect(() => new Keys(randomBytes(32)).decrypt(t)).toThrow();
  });
  it('derives independent keys per purpose and is deterministic per master key', () => {
    expect(keys.hmac('phone', 'a')).toBe(keys.hmac('phone', 'a'));
    expect(keys.hmac('phone', 'a')).not.toBe(keys.hmac('doc', 'a'));
    expect(keys.hmac('phone', 'a')).not.toBe(new Keys(randomBytes(32)).hmac('phone', 'a'));
    expect(() => new Keys(randomBytes(16))).toThrow();
  });
  it('canonicalises JSON independent of key order', () => {
    expect(canonical({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe(canonical({ a: [2, { c: 2, d: 1 }], b: 1 }));
  });
  it('compares in constant time and handles different lengths', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});

describe('opaque user ids', () => {
  it('are well-formed and do not collide', () => {
    const ids = new Set(Array.from({ length: 5000 }, newUserId));
    expect(ids.size).toBe(5000);
    for (const id of ids) expect(id).toMatch(/^PRF-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  });
});

describe('evidence storage', () => {
  it('recognises images by their bytes, not their label', () => {
    expect(sniffImage(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(20)]))).toBe('image/jpeg');
    expect(sniffImage(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]))).toBe('image/png');
    expect(sniffImage(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(8)]))).toBe('image/webp');
    expect(sniffImage(Buffer.from('<svg onload=alert(1)></svg>'.padEnd(40)))).toBeNull();
    expect(sniffImage(Buffer.from('GIF89a'.padEnd(40)))).toBeNull();
    expect(sniffImage(Buffer.alloc(3))).toBeNull();
  });

  it('round-trips through an encrypted file store and blocks path traversal', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'pruuf-ev-'));
    try {
      const keys = new Keys(randomBytes(32));
      const raw = new FsRawStore(dir);
      const vault = new EvidenceVault(raw, keys);
      const bytes = randomBytes(500);
      const { key } = await vault.put(bytes);
      expect(key).toMatch(/^ev\/[0-9a-f-]{36}$/);
      expect((await raw.get(key)).includes(bytes.subarray(0, 16))).toBe(false);
      expect((await vault.get(key)).equals(bytes)).toBe(true);
      await vault.del(key);
      await expect(vault.get(key)).rejects.toThrow();
      await expect(raw.get('../../etc/passwd')).rejects.toThrow(/invalid storage key/);
      await expect(raw.put('ev/../../escape', Buffer.from('x'))).rejects.toThrow(/invalid storage key/);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it('will not decrypt an object copied under a different key name', async () => {
    const keys = new Keys(randomBytes(32));
    const store = new Map<string, Buffer>();
    const raw = { put: async (k: string, b: Buffer) => void store.set(k, b), get: async (k: string) => store.get(k)!, del: async (k: string) => void store.delete(k) };
    const vault = new EvidenceVault(raw, keys);
    const { key } = await vault.put(Buffer.from('a face photo'));
    store.set('ev/other', store.get(key)!);
    await expect(vault.get('ev/other')).rejects.toThrow();
  });
});

function kvSuite(name: string, make: () => Promise<{ kv: Kv; cleanup?: () => Promise<void> }>) {
  describe(name, () => {
    let kv: Kv;
    let cleanup: (() => Promise<void>) | undefined;
    beforeAll(async () => { ({ kv, cleanup } = await make()); });
    afterAll(async () => { await kv.close(); await cleanup?.(); });
    const k = () => `t:${randomBytes(6).toString('hex')}`;

    it('gets, sets and deletes', async () => {
      const a = k();
      expect(await kv.get(a)).toBeNull();
      await kv.set(a, 'v');
      expect(await kv.get(a)).toBe('v');
      await kv.del(a);
      expect(await kv.get(a)).toBeNull();
    });
    it('expires keys', async () => {
      const a = k();
      await kv.set(a, 'v', 1);
      expect(await kv.get(a)).toBe('v');
      await new Promise((r) => setTimeout(r, 1300));
      expect(await kv.get(a)).toBeNull();
      expect(await kv.ttl(a)).toBeLessThan(0);
    });
    it('setNx only creates once', async () => {
      const a = k();
      expect(await kv.setNx(a, '1', 30)).toBe(true);
      expect(await kv.setNx(a, '2', 30)).toBe(false);
      expect(await kv.get(a)).toBe('1');
    });
    it('take is atomic: only one of many concurrent callers gets the value', async () => {
      const a = k();
      await kv.set(a, 'once', 30);
      const got = await Promise.all(Array.from({ length: 20 }, () => kv.take(a)));
      expect(got.filter((x) => x === 'once')).toHaveLength(1);
    });
    it('counts, starts the window on the first hit and does not extend it', async () => {
      const a = k();
      expect(await kv.incr(a, 30)).toBe(1);
      const ttl1 = await kv.ttl(a);
      expect(ttl1).toBeGreaterThan(0);
      expect(await kv.incr(a, 9999)).toBe(2);
      expect(await kv.ttl(a)).toBeLessThanOrEqual(ttl1);
    });
    it('limits with a fixed window', async () => {
      const a = k();
      const r = [];
      for (let i = 0; i < 5; i++) r.push((await hit(kv, a, 3, 30)).allowed);
      expect(r).toEqual([true, true, true, false, false]);
      expect((await hit(kv, a, 3, 30)).retryAfter).toBeGreaterThan(0);
    });
    it('answers ping', async () => { expect(await kv.ping()).toBe(true); });
  });
}

kvSuite('MemoryKv', async () => ({ kv: new MemoryKv() }));

const hasRedis = existsSync('/usr/bin/redis-server') || existsSync('/usr/local/bin/redis-server');
describe.skipIf(!hasRedis)('RedisKv against a real redis-server', () => {
  let proc: ChildProcess;
  const port = 20000 + Math.floor(Math.random() * 20000);
  let kv: RedisKv;
  beforeAll(async () => {
    proc = spawn('redis-server', ['--port', String(port), '--save', '', '--appendonly', 'no', '--bind', '127.0.0.1'], { stdio: 'ignore' });
    kv = new RedisKv(`redis://127.0.0.1:${port}`);
    for (let i = 0; i < 50; i++) { try { if (await kv.ping()) return; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    throw new Error('redis did not start');
  }, 20000);
  afterAll(async () => { await kv.close().catch(() => {}); proc.kill(); });

  const k = () => `t:${randomBytes(6).toString('hex')}`;
  it('behaves like MemoryKv for the operations the app uses', async () => {
    const a = k();
    expect(await kv.setNx(a, '1', 30)).toBe(true);
    expect(await kv.setNx(a, '2', 30)).toBe(false);
    expect(await kv.take(a)).toBe('1');
    expect(await kv.take(a)).toBeNull();
    const c = k();
    expect(await kv.incr(c, 30)).toBe(1);
    expect(await kv.incr(c, 30)).toBe(2);
    expect(await kv.ttl(c)).toBeGreaterThan(0);
    const r = [];
    const l = k();
    for (let i = 0; i < 4; i++) r.push((await hit(kv, l, 2, 30)).allowed);
    expect(r).toEqual([true, true, false, false]);
    const t = k();
    await kv.set(t, 'x', 1);
    await new Promise((res) => setTimeout(res, 1300));
    expect(await kv.get(t)).toBeNull();
  });

  it('is atomic under concurrency', async () => {
    const a = k();
    await kv.set(a, 'once', 30);
    expect((await Promise.all(Array.from({ length: 30 }, () => kv.take(a)))).filter(Boolean)).toHaveLength(1);
    const n = k();
    await Promise.all(Array.from({ length: 50 }, () => kv.incr(n, 30)));
    expect(await kv.get(n)).toBe('50');
  });

  it('runs the whole OTP and sign-in flow on Redis, including lockout', async () => {
    const h = await makeHarness({}, { kv });
    try {
      const u = await h.signIn('868 555 6001');
      expect((await h.call('GET', '/v1/me', { token: u.token })).status).toBe(200);
      const r = await h.call('POST', '/v1/auth/otp/request', { body: { phone: '868 555 6002', consent: true } });
      const real = h.sms.codeFor('+18685556002')!;
      const wrong = real === '000000' ? '111111' : '000000';
      for (let i = 0; i < 3; i++) await h.call('POST', '/v1/auth/otp/verify', { body: { challengeId: r.body.challengeId, code: wrong } });
      expect((await h.call('POST', '/v1/auth/otp/verify', { body: { challengeId: r.body.challengeId, code: real } })).body.error.code).toBe('OTP_LOCKED');
    } finally { await h.app.close(); await h.ctx.db.close(); }
  });
});
