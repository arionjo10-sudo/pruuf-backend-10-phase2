import { describe, expect, it } from 'vitest';
import { normalizePhone, normalizeTT } from '../src/lib/phone.js';
import { makeHarness } from './helpers/harness.js';

describe('phone normalising', () => {
  it('keeps Trinidad and Tobago as the default', () => {
    expect(normalizePhone('868 555 0142', false)).toBe('+18685550142');
    expect(normalizePhone('(212) 555-0142', false)).toBeNull();
    expect(normalizeTT('(212) 555-0142')).toBeNull();
  });

  it('accepts US numbers only when allowed', () => {
    expect(normalizePhone('(212) 555-0142', true)).toBe('+12125550142');
    expect(normalizePhone('+1 212 555 0142', true)).toBe('+12125550142');
    expect(normalizePhone('868 555 0142', true)).toBe('+18685550142');
  });

  it('rejects junk and invalid area codes even when US is allowed', () => {
    expect(normalizePhone('012 555 0142', true)).toBeNull();
    expect(normalizePhone('212 155 0142', true)).toBeNull();
    expect(normalizePhone('212-CALL-NOW', true)).toBeNull();
    expect(normalizePhone('555 0142', true)).toBeNull();
  });
});

describe('PHONE_ALLOW_US end to end', () => {
  it('refuses a US number by default', async () => {
    const h = await makeHarness();
    try {
      const r = await h.call('POST', '/v1/auth/otp/request', { body: { phone: '212 555 0142', consent: true } });
      expect(r.status).toBe(400);
      expect(r.body.error.code).toBe('INVALID_PHONE');
    } finally { await h.app.close(); await h.ctx.db.close(); }
  });

  it('sends a code to a US number when enabled', async () => {
    const h = await makeHarness({ PHONE_ALLOW_US: 'true' });
    try {
      const r = await h.call('POST', '/v1/auth/otp/request', { body: { phone: '(212) 555-0142', consent: true } });
      expect(r.status).toBe(200);
      expect(r.body.maskedPhone).toBe('+1212***0142');
      expect(h.sms.codeFor('+12125550142')).toMatch(/^\d{6}$/);
    } finally { await h.app.close(); await h.ctx.db.close(); }
  });
});
