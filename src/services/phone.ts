import { randomUUID } from 'node:crypto';
import type { Ctx } from '../context.js';
import { audit, emit } from '../lib/audit.js';
import { badRequest, conflict, tooMany } from '../lib/errors.js';
import { claimAssistCode, peekAssistCode } from './assist.js';
import { newUserId } from '../lib/ids.js';
import { hit } from '../lib/kv.js';
import { sha256Hex } from '../lib/crypto.js';
import { maskPhone, normalizePhone } from '../lib/phone.js';
import { createSession } from './sessions.js';
import { raiseAlert } from './alerts.js';

export const NOTICE_VERSION = 'privacy-notice-2026-5';

interface Challenge {
  ref: string;
  phone: string;
  phoneHash: string;
}

/** The network an address belongs to: the first three parts of an IPv4 address, the first three groups of an IPv6 one. */
export const subnetOf = (ip: string) => {
  const v4 = ip.match(/(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/);
  return v4 ? v4[1]! : ip.split(':').slice(0, 3).join(':');
};

export const phoneHash = (ctx: Ctx, e164: string) => ctx.keys.hmac('phone', e164);

/**
 * Step 1: send a code. Throttles per phone, per IP and per resend window. The response is the same whether or not
 * the number already has an account, so this endpoint cannot be used to find out who is registered.
 */
export async function requestOtp(ctx: Ctx, i: { phone: string; consent: boolean; noticeVersion?: string; ip: string }) {
  const e164 = normalizePhone(i.phone, ctx.cfg.PHONE_ALLOW_US);
  if (!e164) throw badRequest('INVALID_PHONE', ctx.cfg.PHONE_ALLOW_US ? 'Enter a valid Trinidad and Tobago or US mobile number.' : 'Enter a valid Trinidad and Tobago mobile number.');
  if (!i.consent) throw badRequest('CONSENT_REQUIRED', 'You must accept the privacy notice to continue.');
  // The person must have seen the notice that is in force now, not an older copy left open in a tab.
  if (i.noticeVersion !== undefined && i.noticeVersion !== NOTICE_VERSION) throw conflict('NOTICE_VERSION_MISMATCH', 'The privacy notice was updated. Please reload the page and read it again.');
  const ph = phoneHash(ctx, e164);

  const lock = await ctx.kv.ttl(`otp:lock:${ph}`);
  if (lock > 0) throw tooMany('OTP_LOCKED', 'Too many attempts. Try again later.', lock);

  const ipHit = await hit(ctx.kv, `otp:ip:${i.ip}`, ctx.cfg.IP_SENDS_PER_HOUR, 3600);
  if (!ipHit.allowed) throw tooMany('RATE_LIMITED', 'Too many requests. Try again later.', ipHit.retryAfter);

  const fresh = await ctx.kv.setNx(`otp:resend:${ph}`, '1', ctx.cfg.OTP_RESEND_SEC);
  if (!fresh) throw tooMany('OTP_RESEND_TOO_SOON', 'Wait a moment before asking for another code.', Math.max(1, await ctx.kv.ttl(`otp:resend:${ph}`)));

  const hourly = await hit(ctx.kv, `otp:sends:${ph}`, ctx.cfg.OTP_SENDS_PER_HOUR, 3600);
  if (!hourly.allowed) throw tooMany('OTP_SEND_LIMIT', 'Too many codes requested. Try again later.', hourly.retryAfter);

  // Text-message pumping: an attacker asks for codes to numbers they profit from. They tend to sit in one block of
  // consecutive numbers, and come from one network. Cap both, and cap the whole day's spend as a last resort.
  const block = await hit(ctx.kv, `otp:block:${sha256Hex(e164.slice(0, -3))}`, ctx.cfg.OTP_PREFIX_PER_HOUR, 3600);
  const net = await hit(ctx.kv, `otp:net:${sha256Hex(subnetOf(i.ip))}`, ctx.cfg.OTP_SUBNET_PER_HOUR, 3600);
  if (!block.allowed || !net.allowed) {
    await raiseAlert(ctx, 'sms_pumping_suspected', 'high', !block.allowed ? 'number-block' : 'network', { by: !block.allowed ? 'many numbers in one block' : 'many numbers from one network', retryAfterSec: (!block.allowed ? block : net).retryAfter });
    throw tooMany('RATE_LIMITED', 'Too many requests. Try again later.', (!block.allowed ? block : net).retryAfter);
  }
  const day = ctx.now().toISOString().slice(0, 10);
  const spent = await ctx.kv.incr(`otp:budget:${day}`, 90_000);
  const budget = ctx.cfg.SMS_DAILY_BUDGET;
  if (spent === Math.ceil(budget * 0.8)) await raiseAlert(ctx, 'sms_budget_warning', 'medium', day, { sent: spent, budget });
  if (spent > budget) {
    await raiseAlert(ctx, 'sms_budget_reached', 'high', day, { sent: spent, budget });
    throw tooMany('SMS_BUSY', 'We cannot send codes right now. Please try again later.', 3600);
  }

  const { ref } = await ctx.phone.start(e164);
  const challengeId = randomUUID();
  const ch: Challenge = { ref, phone: e164, phoneHash: ph };
  await ctx.kv.set(`otp:ch:${challengeId}`, JSON.stringify(ch), ctx.cfg.OTP_TTL_SEC);

  await ctx.db.query('INSERT INTO consents (id, phone_hash, notice_version) VALUES ($1,$2,$3)', [randomUUID(), ph, NOTICE_VERSION]);
  await audit(ctx.db, { actorType: 'user', action: 'otp.sent', subjectType: 'phone', subjectId: ph.slice(0, 12), detail: { provider: ctx.phone.name } });

  return { challengeId, maskedPhone: maskPhone(e164), expiresInSec: ctx.cfg.OTP_TTL_SEC, resendAfterSec: ctx.cfg.OTP_RESEND_SEC, codeLength: 6 };
}

/** Step 2: check the code. Creates the account on first success, then opens a session. */
export async function verifyOtp(ctx: Ctx, i: { challengeId: string; code: string; assistCode?: string }) {
  if (!/^\d{6}$/.test(i.code)) throw badRequest('INVALID_CODE_FORMAT', 'Enter the 6-digit code.');
  // Check the assist code before using up the text-message code, so a stale assist code can be fixed and retried.
  if (i.assistCode) await peekAssistCode(ctx, i.assistCode);
  const raw = await ctx.kv.get(`otp:ch:${i.challengeId}`);
  if (!raw) throw badRequest('OTP_EXPIRED', 'This code has expired. Request a new one.');
  const ch: Challenge = JSON.parse(raw);

  const attempts = await ctx.kv.incr(`otp:att:${i.challengeId}`, ctx.cfg.OTP_TTL_SEC);
  if (attempts > ctx.cfg.OTP_MAX_ATTEMPTS) {
    await ctx.kv.del(`otp:ch:${i.challengeId}`);
    await ctx.kv.set(`otp:lock:${ch.phoneHash}`, '1', ctx.cfg.OTP_LOCK_SEC);
    await audit(ctx.db, { actorType: 'user', action: 'otp.locked', subjectType: 'phone', subjectId: ch.phoneHash.slice(0, 12) });
    throw tooMany('OTP_LOCKED', 'Too many attempts. Try again later.', ctx.cfg.OTP_LOCK_SEC);
  }

  const ok = await ctx.phone.check(ch.ref, ch.phone, i.code);
  if (!ok) {
    await audit(ctx.db, { actorType: 'user', action: 'otp.failed', subjectType: 'phone', subjectId: ch.phoneHash.slice(0, 12), detail: { attempt: attempts } });
    throw badRequest('OTP_INVALID', 'That code is not right.', { attemptsLeft: Math.max(0, ctx.cfg.OTP_MAX_ATTEMPTS - attempts) });
  }
  await ctx.kv.take(`otp:ch:${i.challengeId}`); // one use only

  const verifiedAt = ctx.now();
  const found = await ctx.db.query<{ id: string }>('SELECT id FROM users WHERE phone_hash = $1', [ch.phoneHash]);
  let userId = found.rows[0]?.id;
  let created = false;
  if (!userId) {
    userId = newUserId();
    created = true;
    await ctx.db.tx(async (t) => {
      await t.query('INSERT INTO users (id, phone_hash, phone_enc, phone_last4, webauthn_handle) VALUES ($1,$2,$3,$4,$5)', [
        userId,
        ch.phoneHash,
        ctx.keys.encrypt(ch.phone, `user-phone:${userId}`),
        ch.phone.slice(-4),
        ctx.keys.secretHex(`webauthn-handle:${userId}`).slice(0, 32),
      ]);
      await t.query('INSERT INTO verifications (id, user_id, status) VALUES ($1,$2,$3)', [randomUUID(), userId, 'PENDING']);
      await audit(t, { actorType: 'user', actorId: userId, action: 'user.created', subjectType: 'user', subjectId: userId });
      await emit(t, 'user.created', userId, {});
    });
  }
  const assistedBy = i.assistCode ? await claimAssistCode(ctx, i.assistCode, userId) : null;
  const session = await createSession(ctx, userId, verifiedAt, assistedBy);
  await audit(ctx.db, { actorType: 'user', actorId: userId, action: 'otp.verified', subjectType: 'user', subjectId: userId, detail: assistedBy ? { assistedBy } : undefined });
  return { userId, created, assisted: !!assistedBy, sessionToken: session.token, sessionExpiresAt: session.expiresAt.toISOString() };
}

export async function decryptPhone(ctx: Ctx, userId: string): Promise<string> {
  const { rows } = await ctx.db.query<{ phone_enc: string }>('SELECT phone_enc FROM users WHERE id = $1', [userId]);
  if (!rows[0]) throw conflict('USER_NOT_FOUND', 'Unknown user.');
  return ctx.keys.decrypt(rows[0].phone_enc, `user-phone:${userId}`).toString('utf8');
}
