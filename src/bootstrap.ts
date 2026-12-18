import { loadConfig, type Config } from './config.js';
import type { Ctx } from './context.js';
import { createDb } from './db/index.js';
import { migrate } from './db/migrations.js';
import { Keys } from './lib/crypto.js';
import { MemoryKv, RedisKv, type Kv } from './lib/kv.js';
import { LocalOtpVerifier, TwilioVerifyVerifier, type PhoneVerifier } from './providers/phone.js';
import { ConsoleSmsGateway, HttpSmsGateway, type SmsGateway } from './providers/sms.js';
import { IdswyftProvider } from './providers/idv/idswyft.js';
import { MockIdvProvider } from './providers/idv/mock.js';
import type { IdvProvider } from './providers/idv/types.js';
import { EvidenceVault, FsRawStore, S3RawStore, type RawStore } from './providers/evidence.js';

export interface Overrides {
  kv?: Kv;
  sms?: SmsGateway;
  phone?: PhoneVerifier;
  idv?: IdvProvider;
  raw?: RawStore;
  now?: () => Date;
}

/** Wires configuration to concrete adapters. Tests pass overrides; production passes none. */
export async function buildContext(cfg: Config = loadConfig(), o: Overrides = {}): Promise<Ctx> {
  const db = await createDb(cfg.DATABASE_URL);
  await migrate(db);
  const keys = new Keys(cfg.masterKey);
  const kv = o.kv ?? (cfg.REDIS_URL ? new RedisKv(cfg.REDIS_URL) : new MemoryKv());

  const sms = o.sms ?? (cfg.SMS_GATEWAY === 'http' ? new HttpSmsGateway(cfg.SMS_HTTP_URL!, cfg.SMS_HTTP_TOKEN) : new ConsoleSmsGateway(cfg.NODE_ENV === 'development'));
  const phone =
    o.phone ??
    (cfg.PHONE_PROVIDER === 'twilio_verify'
      ? new TwilioVerifyVerifier({ accountSid: cfg.TWILIO_ACCOUNT_SID!, authToken: cfg.TWILIO_AUTH_TOKEN!, serviceSid: cfg.TWILIO_VERIFY_SERVICE_SID! })
      : new LocalOtpVerifier(kv, keys, sms, { rpId: cfg.RP_ID, ttlSec: cfg.OTP_TTL_SEC, fixedCode: cfg.OTP_FIXED_CODE }));

  const secret = cfg.IDV_WEBHOOK_SECRET ?? keys.secretHex('mock-idv-webhook');
  const idv =
    o.idv ??
    (cfg.IDV_PROVIDER === 'idswyft'
      ? new IdswyftProvider({ baseUrl: cfg.IDSWYFT_BASE_URL!, apiKey: cfg.IDSWYFT_API_KEY!, webhookSecret: secret, sandbox: cfg.IDSWYFT_SANDBOX })
      : new MockIdvProvider(secret, cfg.MOCK_IDV_ASYNC));

  const raw =
    o.raw ??
    (cfg.EVIDENCE_STORE === 's3'
      ? new S3RawStore({ endpoint: cfg.S3_ENDPOINT, region: cfg.S3_REGION, bucket: cfg.S3_BUCKET!, accessKeyId: cfg.S3_ACCESS_KEY_ID!, secretAccessKey: cfg.S3_SECRET_ACCESS_KEY! })
      : new FsRawStore(`${cfg.DATA_DIR}/evidence`));

  return { cfg, db, kv, keys, phone, sms, idv, vault: new EvidenceVault(raw, keys), now: o.now ?? (() => new Date()) };
}

export async function closeContext(ctx: Ctx) {
  await ctx.kv.close();
  await ctx.db.close();
}
