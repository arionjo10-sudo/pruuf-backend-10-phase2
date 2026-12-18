import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { buildApp } from '../../src/app.js';
import { buildContext, closeContext, type Overrides } from '../../src/bootstrap.js';
import { loadConfig } from '../../src/config.js';
import type { Ctx } from '../../src/context.js';
import { MemoryKv } from '../../src/lib/kv.js';
import { MockIdvProvider } from '../../src/providers/idv/mock.js';
import { ConsoleSmsGateway } from '../../src/providers/sms.js';
import type { RawStore } from '../../src/providers/evidence.js';
import { createAdmin, type Role } from '../../src/services/admin.js';
import { SoftAuthenticator } from './authenticator.js';

export const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);

class MemRaw implements RawStore {
  m = new Map<string, Buffer>();
  async put(k: string, b: Buffer) {
    this.m.set(k, b);
  }
  async get(k: string) {
    const b = this.m.get(k);
    if (!b) throw new Error('missing');
    return b;
  }
  async del(k: string) {
    this.m.delete(k);
  }
}

export function testEnv(extra: Record<string, string> = {}) {
  return { NODE_ENV: 'test', MASTER_KEY: randomBytes(32).toString('base64'), DEV_ENDPOINTS: 'true', DATABASE_URL: 'pglite://memory', IP_SENDS_PER_HOUR: '10000', IP_REQUESTS_PER_MINUTE: '100000', OTP_PREFIX_PER_HOUR: '100000', OTP_SUBNET_PER_HOUR: '100000', SMS_DAILY_BUDGET: '10000000', EVIDENCE_VIEWS_PER_HOUR: '100000', EVIDENCE_ALERT_PEOPLE_PER_HOUR: '100000', ASSIST_CODES_PER_DAY: '100000', ...extra };
}

export interface Harness {
  ctx: Ctx;
  app: Awaited<ReturnType<typeof buildApp>>;
  sms: ConsoleSmsGateway;
  idv: MockIdvProvider;
  raw: MemRaw;
  clock: { now: Date; advance(ms: number): void };
  close(): Promise<void>;
  call(method: 'GET' | 'POST', url: string, o?: { token?: string; body?: unknown; headers?: Record<string, string> }): Promise<{ status: number; body: any; headers: Record<string, any> }>;
  upload(url: string, token: string, file: Buffer, fields?: Record<string, string>): Promise<{ status: number; body: any }>;
  signIn(phone?: string): Promise<{ token: string; userId: string; phone: string }>;
  bindDevice(token: string, auth?: SoftAuthenticator): Promise<{ auth: SoftAuthenticator; deviceId: string; bindingStrength: string }>;
  deviceLogin(token: string, auth: SoftAuthenticator): Promise<void>;
  runVerification(token: string, o?: { scenario?: string; docType?: string; profile?: Record<string, string> }): Promise<{ idvId: string; final: any }>;
  adminLogin(role?: Role): Promise<{ token: string; id: string }>;
}

let phoneSeq = 5550100;

/** Set TEST_PG_ADMIN_URL=postgres://user@host:port/postgres to run every suite on real PostgreSQL instead of PGlite. */
async function freshPgDatabase(adminUrl: string) {
  const name = `pruuf_t_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const u = new URL(adminUrl);
  u.pathname = `/${name}`;
  return { url: u.toString(), drop: async () => { const a = new pg.Client({ connectionString: adminUrl }); await a.connect(); await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await a.end(); } };
}

export async function makeHarness(env: Record<string, string> = {}, o: Overrides = {}): Promise<Harness> {
  const pgDb = process.env.TEST_PG_ADMIN_URL ? await freshPgDatabase(process.env.TEST_PG_ADMIN_URL) : null;
  const cfg = loadConfig(testEnv({ ...(pgDb ? { DATABASE_URL: pgDb.url } : {}), ...env }));
  const sms = new ConsoleSmsGateway();
  const raw = new MemRaw();
  const clock = { now: new Date('2026-12-09T12:00:00Z'), advance(ms: number) { this.now = new Date(this.now.getTime() + ms); } };
  const secret = 'test-webhook-secret';
  const idv = new MockIdvProvider(secret, env.MOCK_IDV_ASYNC === 'true', -1);
  const ctx = await buildContext(cfg, { kv: new MemoryKv(), sms, raw, idv, now: () => clock.now, ...o });
  const app = await buildApp(ctx);
  await app.ready();
  idv.sink = (body, headers) => app.inject({ method: 'POST', url: '/v1/webhooks/idv', headers, payload: body });

  const h: Harness = {
    ctx, app, sms, idv, raw, clock,
    close: async () => { await app.close(); await closeContext(ctx); await pgDb?.drop(); },
    async call(method, url, o = {}) {
      const res = await app.inject({
        method, url,
        headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}), ...o.headers },
        payload: o.body !== undefined ? JSON.stringify(o.body) : undefined,
      });
      let body: any = res.body;
      try { body = JSON.parse(res.body); } catch { /* binary or empty */ }
      return { status: res.statusCode, body, headers: res.headers };
    },
    async upload(url, token, file, fields = {}) {
      const boundary = `----t${randomBytes(6).toString('hex')}`;
      const parts: Buffer[] = [];
      for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\ncontent-disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
      parts.push(Buffer.from(`--${boundary}\r\ncontent-disposition: form-data; name="file"; filename="x.jpg"\r\ncontent-type: image/jpeg\r\n\r\n`), file, Buffer.from(`\r\n--${boundary}--\r\n`));
      const res = await app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}`, 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: Buffer.concat(parts) });
      let body: any = res.body;
      try { body = JSON.parse(res.body); } catch { /* */ }
      return { status: res.statusCode, body };
    },
    async signIn(phone = `868 555 ${String(phoneSeq++).slice(-4)}`) {
      const e164 = `+1868${phone.replace(/\D/g, '').slice(-7)}`;
      await ctx.kv.del(`otp:resend:${ctx.keys.hmac('phone', e164)}`);
      const r = await h.call('POST', '/v1/auth/otp/request', { body: { phone, consent: true } });
      if (r.status !== 200) throw new Error(`otp request failed ${r.status} ${JSON.stringify(r.body)}`);
      const code = sms.codeFor(e164)!;
      const v = await h.call('POST', '/v1/auth/otp/verify', { body: { challengeId: r.body.challengeId, code } });
      if (v.status !== 200) throw new Error(`otp verify failed ${v.status} ${JSON.stringify(v.body)}`);
      return { token: v.body.sessionToken, userId: v.body.userId, phone: e164 };
    },
    async bindDevice(token, auth = new SoftAuthenticator()) {
      const opts = await h.call('POST', '/v1/devices/register/options', { token });
      if (opts.status !== 200) throw new Error(`reg options ${opts.status} ${JSON.stringify(opts.body)}`);
      const v = await h.call('POST', '/v1/devices/register/verify', { token, body: { response: auth.register(opts.body.challenge) } });
      if (v.status !== 200) throw new Error(`reg verify ${v.status} ${JSON.stringify(v.body)}`);
      return { auth, deviceId: v.body.deviceId, bindingStrength: v.body.bindingStrength };
    },
    async deviceLogin(token, auth) {
      const opts = await h.call('POST', '/v1/devices/auth/options', { token });
      const v = await h.call('POST', '/v1/devices/auth/verify', { token, body: { response: auth.assert(opts.body.challenge) } });
      if (v.status !== 200) throw new Error(`device login ${v.status} ${JSON.stringify(v.body)}`);
    },
    async runVerification(token, o = {}) {
      const docType = o.docType ?? 'national_id';
      const s = await h.call('POST', '/v1/verification/start', { token, body: { documentType: docType, test: { scenario: o.scenario ?? 'pass', profile: o.profile } } });
      if (s.status !== 200) throw new Error(`start ${s.status} ${JSON.stringify(s.body)}`);
      const id = s.body.idvSessionId as string;
      await h.upload(`/v1/verification/${id}/document/front`, token, JPEG);
      if (docType !== 'passport') await h.upload(`/v1/verification/${id}/document/back`, token, JPEG);
      const l = await h.upload(`/v1/verification/${id}/liveness`, token, JPEG, { metadata: JSON.stringify({ frames: 3 }) });
      if (l.status !== 200) throw new Error(`liveness ${l.status} ${JSON.stringify(l.body)}`);
      return { idvId: id, final: l.body };
    },
    async adminLogin(role: Role = 'admin') {
      const email = `${role}-${randomBytes(3).toString('hex')}@pruuf.test`;
      const id = await createAdmin(ctx, { email, name: `${role} tester`, role, password: 'correct horse battery' });
      const r = await h.call('POST', '/admin/v1/login', { body: { email, password: 'correct horse battery' } });
      if (r.status !== 200) throw new Error(`admin login ${r.status}`);
      return { token: r.body.token, id };
    },
  };
  return h;
}
