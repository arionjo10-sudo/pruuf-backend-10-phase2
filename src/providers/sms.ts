/** Delivers a text message. Swap this for your local carrier's gateway without touching OTP logic. */
export interface SmsGateway {
  send(toE164: string, body: string): Promise<{ id: string }>;
}

/** Development only. Keeps messages in memory so tests and the dev endpoint can read the code. */
export class ConsoleSmsGateway implements SmsGateway {
  sent: { to: string; body: string; at: Date }[] = [];
  constructor(private echo = false) {}
  async send(to: string, body: string) {
    this.sent.push({ to, body, at: new Date() });
    if (this.sent.length > 100) this.sent.shift();
    if (this.echo) console.log(`[sms:console] to=${to} body=${JSON.stringify(body)}`);
    return { id: `console-${this.sent.length}` };
  }
  last(to: string) {
    return [...this.sent].reverse().find((m) => m.to === to);
  }
  codeFor(to: string): string | undefined {
    return this.last(to)?.body.match(/\b(\d{6})\b/)?.[1];
  }
}

/** Generic JSON-over-HTTP gateway: POST { to, body } with a bearer token. Adapt the payload to your carrier. */
export class HttpSmsGateway implements SmsGateway {
  constructor(private url: string, private token?: string, private fetchImpl: typeof fetch = fetch) {}
  async send(to: string, body: string) {
    const res = await this.fetchImpl(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) },
      body: JSON.stringify({ to, body }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`sms gateway responded ${res.status}`);
    const j: any = await res.json().catch(() => ({}));
    return { id: String(j.id ?? j.message_id ?? 'unknown') };
  }
}
