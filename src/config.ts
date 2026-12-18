import { z } from 'zod';

const flag = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');
const num = (d: number) => z.coerce.number().default(d);
const opt = z.string().optional();

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: num(8080),
  LOG_LEVEL: z.string().default('info'),
  TRUST_PROXY: flag,
  DEV_ENDPOINTS: flag,
  /** Serve the bundled web client (web/) from this server: citizen app at /, staff console at /admin. */
  SERVE_WEB: flag,
  /** Development only: create demo staff accounts at startup so the console can be tried at once. */
  DEV_SEED_ADMINS: flag,
  /** Demo only: a fictional bank (Coralwind) that uses PRUUF Verify for account opening, at /bank. Refused in production. */
  DEMO_BANK: flag,
  /** Also accept US/Canada (+1) numbers. For testing with your own phone; leave off for a real Trinidad and Tobago launch. */
  PHONE_ALLOW_US: flag,

  DATABASE_URL: z.string().default('pglite://memory'),
  REDIS_URL: opt,
  /** base64 of 32 random bytes. Every encryption and HMAC key is derived from it. */
  MASTER_KEY: z.string().min(1),

  RP_ID: z.string().default('localhost'),
  RP_NAME: z.string().default('PRUUF Verify'),
  ALLOWED_ORIGINS: z.string().default('http://localhost:3000'),

  PHONE_PROVIDER: z.enum(['local', 'twilio_verify']).default('local'),
  SMS_GATEWAY: z.enum(['console', 'http']).default('console'),
  SMS_HTTP_URL: opt,
  SMS_HTTP_TOKEN: opt,
  TWILIO_ACCOUNT_SID: opt,
  TWILIO_AUTH_TOKEN: opt,
  TWILIO_VERIFY_SERVICE_SID: opt,
  OTP_FIXED_CODE: z.string().regex(/^\d{6}$/).optional(),
  OTP_TTL_SEC: num(300),
  OTP_MAX_ATTEMPTS: num(3),
  OTP_RESEND_SEC: num(30),
  OTP_SENDS_PER_HOUR: num(5),
  OTP_LOCK_SEC: num(900),
  IP_SENDS_PER_HOUR: num(20),
  IP_REQUESTS_PER_MINUTE: num(300),

  SESSION_TTL_SEC: num(7200),
  /** Staff console: every staff member must set up an authenticator app before they can use it. Required in production. */
  ADMIN_MFA_REQUIRED: flag,
  ADMIN_IDLE_MIN: num(30),
  ADMIN_MAX_SESSIONS: num(3),
  ADMIN_LOGIN_IP_PER_15MIN: num(60),
  ADMIN_LOGIN_PER_EMAIL_15MIN: num(10),
  /** Wrong passwords for one staff account, from any address, in an hour, before unfamiliar addresses are locked out of it. */
  ADMIN_ACCOUNT_FAILS_PER_HOUR: num(30),
  /** Text-message abuse (SMS pumping): codes to one number block (all but the last 3 digits) and from one network per hour, and all codes per day. */
  OTP_PREFIX_PER_HOUR: num(15),
  OTP_SUBNET_PER_HOUR: num(30),
  SMS_DAILY_BUDGET: num(3000),
  /** Evidence photos one staff member may open per hour, and how many different people trigger an alert. */
  EVIDENCE_VIEWS_PER_HOUR: num(90),
  EVIDENCE_ALERT_PEOPLE_PER_HOUR: num(25),
  ASSIST_CODES_PER_DAY: num(40),
  DEVICE_AUTH_FRESH_SEC: num(1800),
  REQUIRE_SINGLE_DEVICE_BINDING: flag,

  IDV_PROVIDER: z.enum(['mock', 'idswyft']).default('mock'),
  MOCK_IDV_ASYNC: flag,
  IDSWYFT_BASE_URL: opt,
  IDSWYFT_API_KEY: opt,
  IDSWYFT_SANDBOX: flag,
  IDV_WEBHOOK_SECRET: opt,

  EVIDENCE_STORE: z.enum(['fs', 's3']).default('fs'),
  DATA_DIR: z.string().default('./data'),
  S3_ENDPOINT: opt,
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: opt,
  S3_ACCESS_KEY_ID: opt,
  S3_SECRET_ACCESS_KEY: opt,
  EVIDENCE_RETENTION_DAYS: num(30),

  FACE_MATCH_THRESHOLD: num(0.8),
  FACE_REJECT_BELOW: num(0.4),
  VERIFICATION_MAX_AGE_DAYS: num(730),
  IDV_ATTEMPTS_PER_DAY: num(3),
  APPEAL_TARGET_HOURS: num(48),
  ALLOWED_COUNTRIES: z.string().default('TT'),
  /** "name:key,name2:key2" for server-to-server callers of /internal/v1 */
  SERVICE_API_KEYS: opt,
});

export type Config = ReturnType<typeof loadConfig>;

export function loadConfig(env: Record<string, string | undefined> = process.env) {
  // An empty variable ("PORT=") means "not set". Without this, z.coerce.number() would turn it into 0.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ''));
  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${msg}`);
  }
  const e = parsed.data;
  const problems: string[] = [];
  const master = Buffer.from(e.MASTER_KEY, 'base64');
  if (master.length !== 32) problems.push('MASTER_KEY must be base64 of exactly 32 bytes');
  if (e.PHONE_PROVIDER === 'twilio_verify' && !(e.TWILIO_ACCOUNT_SID && e.TWILIO_AUTH_TOKEN && e.TWILIO_VERIFY_SERVICE_SID))
    problems.push('twilio_verify needs TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_VERIFY_SERVICE_SID');
  if (e.PHONE_PROVIDER === 'local' && e.SMS_GATEWAY === 'http' && !e.SMS_HTTP_URL) problems.push('SMS_GATEWAY=http needs SMS_HTTP_URL');
  if (e.IDV_PROVIDER === 'idswyft' && !(e.IDSWYFT_BASE_URL && e.IDSWYFT_API_KEY && e.IDV_WEBHOOK_SECRET))
    problems.push('idswyft needs IDSWYFT_BASE_URL, IDSWYFT_API_KEY and IDV_WEBHOOK_SECRET');
  if (e.EVIDENCE_STORE === 's3' && !(e.S3_BUCKET && e.S3_ACCESS_KEY_ID && e.S3_SECRET_ACCESS_KEY))
    problems.push('s3 evidence store needs S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY');

  if (e.NODE_ENV === 'production') {
    if (e.IDV_PROVIDER === 'mock') problems.push('production cannot use the mock IDV provider');
    if (e.PHONE_PROVIDER === 'local' && e.SMS_GATEWAY === 'console') problems.push('production cannot use the console SMS gateway');
    if (e.OTP_FIXED_CODE) problems.push('production cannot set OTP_FIXED_CODE');
    if (e.DEV_ENDPOINTS) problems.push('production cannot enable DEV_ENDPOINTS');
    if (!e.ADMIN_MFA_REQUIRED) problems.push('production needs ADMIN_MFA_REQUIRED=true');
    if (e.DEV_SEED_ADMINS) problems.push('production cannot enable DEV_SEED_ADMINS');
    if (e.DEMO_BANK) problems.push('production cannot enable DEMO_BANK');
    if (!e.REDIS_URL) problems.push('production needs REDIS_URL');
    if (e.DATABASE_URL.startsWith('pglite://')) problems.push('production needs a real PostgreSQL DATABASE_URL');
    if (e.RP_ID === 'localhost') problems.push('production needs a real RP_ID');
    if (e.ALLOWED_ORIGINS.includes('localhost')) problems.push('production ALLOWED_ORIGINS must not include localhost');
  }
  if (problems.length) throw new Error(`Invalid configuration: ${problems.join('; ')}`);

  return {
    ...e,
    isProd: e.NODE_ENV === 'production',
    masterKey: master,
    allowedOrigins: e.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
    allowedCountries: e.ALLOWED_COUNTRIES.split(',').map((s) => s.trim().toUpperCase()),
    serviceKeys: Object.fromEntries(
      (e.SERVICE_API_KEYS ?? '').split(',').filter(Boolean).map((p) => {
        const i = p.indexOf(':');
        return [p.slice(i + 1), p.slice(0, i)] as const; // key -> name
      }),
    ) as Record<string, string>,
    supportedDocTypes: ['national_id', 'permit', 'passport'] as string[],
  };
}
