import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../src/config.js';

const key = () => randomBytes(32).toString('base64');
const prod = (o: Record<string, string | undefined> = {}) => ({
  NODE_ENV: 'production', ADMIN_MFA_REQUIRED: 'true', MASTER_KEY: key(), DATABASE_URL: 'postgres://u:p@db:5432/pruuf', REDIS_URL: 'redis://redis:6379',
  RP_ID: 'verify.example.tt', ALLOWED_ORIGINS: 'https://verify.example.tt', PHONE_PROVIDER: 'twilio_verify',
  TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', TWILIO_VERIFY_SERVICE_SID: 'VA1',
  IDV_PROVIDER: 'idswyft', IDSWYFT_BASE_URL: 'https://idv.internal', IDSWYFT_API_KEY: 'k', IDV_WEBHOOK_SECRET: 's', ...o,
});

describe('configuration', () => {
  it('accepts a complete production configuration', () => {
    const c = loadConfig(prod());
    expect(c.isProd).toBe(true);
    expect(c.masterKey).toHaveLength(32);
    expect(c.allowedCountries).toEqual(['TT']);
  });

  it('accepts a development configuration with only a master key', () => {
    const c = loadConfig({ MASTER_KEY: key() });
    expect(c).toMatchObject({ NODE_ENV: 'development', PHONE_PROVIDER: 'local', IDV_PROVIDER: 'mock', DATABASE_URL: 'pglite://memory' });
  });

  it.each([
    ['mock IDV in production', { IDV_PROVIDER: 'mock' }, /mock IDV/],
    ['console SMS in production', { PHONE_PROVIDER: 'local', SMS_GATEWAY: 'console' }, /console SMS/],
    ['fixed OTP code in production', { OTP_FIXED_CODE: '123456', PHONE_PROVIDER: 'local', SMS_GATEWAY: 'http', SMS_HTTP_URL: 'https://sms' }, /OTP_FIXED_CODE/],
    ['dev endpoints in production', { DEV_ENDPOINTS: 'true' }, /DEV_ENDPOINTS/],
    ['demo staff accounts in production', { DEV_SEED_ADMINS: 'true' }, /DEV_SEED_ADMINS/],
    ['demo bank in production', { DEMO_BANK: 'true' }, /DEMO_BANK/],
    ['staff without MFA in production', { ADMIN_MFA_REQUIRED: 'false' }, /ADMIN_MFA_REQUIRED/],
    ['no Redis in production', { REDIS_URL: undefined }, /REDIS_URL/],
    ['embedded database in production', { DATABASE_URL: 'pglite://memory' }, /real PostgreSQL/],
    ['localhost relying party in production', { RP_ID: 'localhost' }, /RP_ID/],
    ['localhost origin in production', { ALLOWED_ORIGINS: 'http://localhost:3000' }, /ALLOWED_ORIGINS/],
  ])('refuses to start: %s', (_n, o, re) => {
    expect(() => loadConfig(prod(o as any))).toThrow(re);
  });

  it('refuses a missing, short or non-base64 master key', () => {
    expect(() => loadConfig({})).toThrow(/MASTER_KEY/);
    expect(() => loadConfig({ MASTER_KEY: Buffer.alloc(16).toString('base64') })).toThrow(/32 bytes/);
    expect(() => loadConfig({ MASTER_KEY: 'not base64 at all!!' })).toThrow(/32 bytes/);
  });

  it('requires provider credentials when a provider is selected', () => {
    expect(() => loadConfig({ MASTER_KEY: key(), PHONE_PROVIDER: 'twilio_verify' })).toThrow(/TWILIO/);
    expect(() => loadConfig({ MASTER_KEY: key(), IDV_PROVIDER: 'idswyft' })).toThrow(/IDSWYFT_BASE_URL/);
    expect(() => loadConfig({ MASTER_KEY: key(), EVIDENCE_STORE: 's3' })).toThrow(/S3_BUCKET/);
    expect(() => loadConfig({ MASTER_KEY: key(), SMS_GATEWAY: 'http' })).toThrow(/SMS_HTTP_URL/);
  });

  it('reports every problem at once', () => {
    expect(() => loadConfig(prod({ IDV_PROVIDER: 'mock', DEV_ENDPOINTS: 'true', RP_ID: 'localhost' }))).toThrow(/mock IDV.*DEV_ENDPOINTS.*RP_ID/);
  });

  it('parses service keys, countries and numbers', () => {
    const c = loadConfig({ MASTER_KEY: key(), SERVICE_API_KEYS: 'issuer:abc,rp:def', ALLOWED_COUNTRIES: 'tt, bb', OTP_MAX_ATTEMPTS: '5' });
    expect(c.serviceKeys).toEqual({ abc: 'issuer', def: 'rp' });
    expect(c.allowedCountries).toEqual(['TT', 'BB']);
    expect(c.OTP_MAX_ATTEMPTS).toBe(5);
  });

  it('treats empty variables as unset instead of coercing them to zero or empty secrets', () => {
    const c = loadConfig({ MASTER_KEY: key(), PORT: '', REDIS_URL: '', OTP_TTL_SEC: '', IDV_WEBHOOK_SECRET: '' });
    expect(c.PORT).toBe(8080);
    expect(c.OTP_TTL_SEC).toBe(300);
    expect(c.REDIS_URL).toBeUndefined();
    expect(c.IDV_WEBHOOK_SECRET).toBeUndefined();
    expect(() => loadConfig({ MASTER_KEY: key(), IDV_PROVIDER: 'idswyft', IDSWYFT_BASE_URL: 'https://x', IDSWYFT_API_KEY: 'k', IDV_WEBHOOK_SECRET: '' })).toThrow(/idswyft needs/);
  });

  it('loads the shipped .env.example without surprises once the two secrets are filled in', async () => {
    const { readFileSync } = await import('node:fs');
    const env: Record<string, string> = {};
    for (const line of readFileSync(new URL('../.env.example', import.meta.url), 'utf8').split('\n')) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m) env[m[1]!] = m[2]!.trim();
    }
    for (const [k, v] of Object.entries(env)) expect(v, `${k} must not carry a trailing comment`).not.toMatch(/\s#|^#/);
    const c = loadConfig({ ...env, MASTER_KEY: key(), POSTGRES_PASSWORD: 'x' });
    expect(c).toMatchObject({ NODE_ENV: 'development', PORT: 8080, PHONE_PROVIDER: 'local', IDV_PROVIDER: 'mock', FACE_MATCH_THRESHOLD: 0.8, VERIFICATION_MAX_AGE_DAYS: 730 });
  });

  it('rejects an invalid fixed OTP code', () => {
    expect(() => loadConfig({ MASTER_KEY: key(), OTP_FIXED_CODE: '12ab' })).toThrow(/OTP_FIXED_CODE/);
  });
});
