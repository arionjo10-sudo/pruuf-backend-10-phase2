import { Redis } from 'ioredis';

/** Short-lived state: OTP challenges, WebAuthn challenges, rate-limit counters, job leases. */
export interface Kv {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSec?: number): Promise<void>;
  /** Set only if absent. Returns true when this call created the key. */
  setNx(key: string, value: string, ttlSec: number): Promise<boolean>;
  /** Atomic read-and-delete, for one-time challenges. */
  take(key: string): Promise<string | null>;
  del(key: string): Promise<void>;
  /** Increment and return the new count. The TTL starts on the first increment. */
  incr(key: string, ttlSec: number): Promise<number>;
  ttl(key: string): Promise<number>;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}

export class MemoryKv implements Kv {
  private m = new Map<string, { v: string; exp: number | null }>();
  private live(k: string) {
    const e = this.m.get(k);
    if (!e) return undefined;
    if (e.exp !== null && e.exp <= Date.now()) {
      this.m.delete(k);
      return undefined;
    }
    return e;
  }
  async get(k: string) {
    return this.live(k)?.v ?? null;
  }
  async set(k: string, v: string, ttl?: number) {
    this.m.set(k, { v, exp: ttl ? Date.now() + ttl * 1000 : null });
  }
  async setNx(k: string, v: string, ttl: number) {
    if (this.live(k)) return false;
    this.m.set(k, { v, exp: Date.now() + ttl * 1000 });
    return true;
  }
  async take(k: string) {
    const e = this.live(k);
    this.m.delete(k);
    return e?.v ?? null;
  }
  async del(k: string) {
    this.m.delete(k);
  }
  async incr(k: string, ttl: number) {
    const e = this.live(k);
    const n = (e ? Number(e.v) : 0) + 1;
    this.m.set(k, { v: String(n), exp: e ? e.exp : Date.now() + ttl * 1000 });
    return n;
  }
  async ttl(k: string) {
    const e = this.live(k);
    if (!e) return -2;
    return e.exp === null ? -1 : Math.max(1, Math.ceil((e.exp - Date.now()) / 1000));
  }
  async ping() {
    return true;
  }
  async close() {
    this.m.clear();
  }
}

export class RedisKv implements Kv {
  private r: Redis;
  constructor(url: string) {
    this.r = new Redis(url, { maxRetriesPerRequest: 2, enableReadyCheck: true, lazyConnect: false });
  }
  get(k: string) {
    return this.r.get(k);
  }
  async set(k: string, v: string, ttl?: number) {
    if (ttl) await this.r.set(k, v, 'EX', ttl);
    else await this.r.set(k, v);
  }
  async setNx(k: string, v: string, ttl: number) {
    return (await this.r.set(k, v, 'EX', ttl, 'NX')) === 'OK';
  }
  take(k: string) {
    return this.r.getdel(k);
  }
  async del(k: string) {
    await this.r.del(k);
  }
  async incr(k: string, ttl: number) {
    const n = await this.r.incr(k);
    if (n === 1) await this.r.expire(k, ttl);
    return n;
  }
  ttl(k: string) {
    return this.r.ttl(k);
  }
  async ping() {
    return (await this.r.ping()) === 'PONG';
  }
  async close() {
    await this.r.quit();
  }
}

/** Fixed-window limiter. Returns whether the call is allowed and how long until the window resets. */
export async function hit(kv: Kv, key: string, max: number, windowSec: number) {
  const count = await kv.incr(key, windowSec);
  return { allowed: count <= max, count, retryAfter: count <= max ? 0 : Math.max(1, await kv.ttl(key)) };
}
