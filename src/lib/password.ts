import { badRequest } from './errors.js';

const COMMON = ['password', 'passw0rd', 'qwerty', 'letmein', 'welcome', 'admin', 'iloveyou', 'changeme', 'trinidad', 'tobago', 'pruuf', '123456', 'abcdef', 'monkey', 'dragon'];

/** Length beats complexity rules. Reject the passwords that attackers try first, and anything built from the person's own email. */
export function checkPasswordPolicy(pw: string, email?: string) {
  if (pw.length < 12) throw badRequest('WEAK_PASSWORD', 'Use at least 12 characters.');
  if (pw.length > 200) throw badRequest('WEAK_PASSWORD', 'Use at most 200 characters.');
  if (/^(.)\1+$/.test(pw)) throw badRequest('WEAK_PASSWORD', 'Do not repeat a single character.');
  if (new Set(pw.toLowerCase()).size < 6) throw badRequest('WEAK_PASSWORD', 'Use a less repetitive password.');
  const low = pw.toLowerCase();
  if (COMMON.some((c) => low === c || (low.startsWith(c) && /^[\d!@#$%^&*._-]*$/.test(low.slice(c.length)))))
    throw badRequest('WEAK_PASSWORD', 'That password is too common. Try a few unrelated words.');
  const local = email?.split('@')[0]?.toLowerCase();
  if (local && local.length >= 4 && low.includes(local)) throw badRequest('WEAK_PASSWORD', 'Do not use your email name in your password.');
}
