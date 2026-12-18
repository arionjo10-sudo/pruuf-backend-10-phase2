import { randomInt } from 'node:crypto';
import type { Kv } from '../lib/kv.js';
import type { Keys } from '../lib/crypto.js';
import { safeEqual } from '../lib/crypto.js';
import type { SmsGateway } from './sms.js';

/**
 * Proves control of a phone number. The service layer owns throttling, attempt limits and
 * challenge lifetime; implementations only start a challenge and check a code.
 */
export interface PhoneVerifier {
  readonly name: string;
  start(phoneE164: string): Promise<{ ref: string }>;
  check(ref: string, phoneE164: string, code: string): Promise<boolean>;
}

/** Generates and hashes the code itself, then sends it through any SmsGateway (console, local carrier). */
export class LocalOtpVerifier implements PhoneVerifier {
  readonly name = 'local_otp';
  constructor(
    private kv: Kv,
    private keys: Keys,
    private sms: SmsGateway,
    private o: { rpId: string; ttlSec: number; fixedCode?: string },
  ) {}
  async start(phone: string) {
    const code = this.o.fixedCode ?? String(randomInt(0, 1_000_000)).padStart(6, '0');
    const ref = `lo_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    // Only a keyed hash of the code is kept, never the code.
    await this.kv.set(`otp:code:${ref}`, this.keys.hmac('otp', `${ref}:${code}`), this.o.ttlSec);
    // The last line follows the WebOTP format so browsers and phones can offer the code automatically.
    await this.sms.send(phone, `${code} is your PRUUF verification code. It expires in ${Math.round(this.o.ttlSec / 60)} minutes. Do not share it with anyone.\n\n@${this.o.rpId} #${code}`);
    return { ref };
  }
  async check(ref: string, _phone: string, code: string) {
    const stored = await this.kv.get(`otp:code:${ref}`);
    if (!stored) return false;
    const ok = safeEqual(stored, this.keys.hmac('otp', `${ref}:${code}`));
    if (ok) await this.kv.del(`otp:code:${ref}`);
    return ok;
  }
}

/** Twilio Verify. Twilio generates, sends and checks the code; we never see it. */
export class TwilioVerifyVerifier implements PhoneVerifier {
  readonly name = 'twilio_verify';
  constructor(
    private c: { accountSid: string; authToken: string; serviceSid: string },
    private fetchImpl: typeof fetch = fetch,
  ) {}
  private async post(path: string, form: Record<string, string>) {
    const res = await this.fetchImpl(`https://verify.twilio.com/v2/Services/${this.c.serviceSid}/${path}`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${this.c.accountSid}:${this.c.authToken}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(form),
      signal: AbortSignal.timeout(10_000),
    });
    const json: any = await res.json().catch(() => ({}));
    return { status: res.status, json };
  }
  async start(phone: string) {
    const { status, json } = await this.post('Verifications', { To: phone, Channel: 'sms' });
    if (status >= 300 || !json.sid) throw new Error(`twilio verify start failed (${status})`);
    return { ref: String(json.sid) };
  }
  async check(_ref: string, phone: string, code: string) {
    const { status, json } = await this.post('VerificationCheck', { To: phone, Code: code });
    if (status === 404) return false; // expired or already approved
    if (status >= 300) throw new Error(`twilio verify check failed (${status})`);
    return json.status === 'approved';
  }
}
