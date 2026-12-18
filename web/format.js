// Phone numbers the way people write them: (868) 555-0142.

/** Keep only the digits of a +1 number, at most 10, dropping a leading country code. */
export const phoneDigits = (raw) => String(raw ?? '').replace(/\D/g, '').replace(/^1(?=\d{10})/, '').slice(0, 10);

/** "9293693381" becomes "(929) 369-3381", building up as the person types. */
export function fmtPhone(raw) {
  const d = phoneDigits(raw);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `(${d.slice(0, 3)}) ${d.slice(3)}`;
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
}

/** Format as the person types, keeping the caret after the last digit they typed. */
export function formatAsTyped(input) {
  const before = input.value;
  const digitsBeforeCaret = phoneDigits(before.slice(0, input.selectionStart ?? before.length)).length;
  const next = fmtPhone(before);
  if (next === before) return;
  input.value = next;
  let seen = 0, pos = next.length;
  if (digitsBeforeCaret < phoneDigits(next).length) {
    pos = 0;
    for (; pos < next.length && seen < digitsBeforeCaret; pos++) if (/\d/.test(next[pos])) seen++;
  }
  input.setSelectionRange(pos, pos);
}

/** The server sends "+1868***0142". Show it as "+1 (868) •••-0142". */
export function prettyMasked(masked) {
  const m = /^\+1(\d{3})\*+(\d{4})$/.exec(String(masked ?? ''));
  return m ? `+1 (${m[1]}) •••-${m[2]}` : String(masked ?? '');
}

/** "ends 0142" is how the staff console shows a phone. */
export const prettyLast4 = (last4) => `(•••) •••-${last4}`;
