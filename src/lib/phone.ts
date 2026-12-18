/**
 * Normalises a Trinidad and Tobago mobile number to E.164 (+1868XXXXXXX).
 * Accepts "868 555 0142", "(868) 555-0142", "1 868 555 0142" and "+18685550142".
 * Returns null for anything else, including letters.
 */
export function normalizeTT(input: string): string | null {
  const s = input.trim();
  if (/[a-z]/i.test(s)) return null;
  let digits = s.replace(/\D/g, '');
  if (digits.length === 10 && digits.startsWith('868')) digits = `1${digits}`;
  return /^1868[2-9]\d{6}$/.test(digits) ? `+${digits}` : null;
}

/**
 * Like normalizeTT, but when allowUs is true it also accepts a US or Canadian (+1) number such as
 * "(212) 555-0142" or "+1 212 555 0142". Used only so a developer can test with a real phone before they have
 * a Trinidad and Tobago number to hand. Trinidad and Tobago stays the default.
 */
export function normalizePhone(input: string, allowUs: boolean): string | null {
  const tt = normalizeTT(input);
  if (tt || !allowUs) return tt;
  const s = input.trim();
  if (/[a-z]/i.test(s)) return null;
  let digits = s.replace(/\D/g, '');
  if (digits.length === 10) digits = `1${digits}`;
  return /^1[2-9]\d{2}[2-9]\d{6}$/.test(digits) ? `+${digits}` : null;
}

export const maskPhone = (e164: string) => `${e164.slice(0, 5)}***${e164.slice(-4)}`;
