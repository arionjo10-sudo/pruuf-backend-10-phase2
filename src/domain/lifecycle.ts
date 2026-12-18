export type Status = 'PENDING' | 'IN_PROGRESS' | 'VERIFIED' | 'UNDER_REVIEW' | 'FAILED' | 'EXPIRED' | 'SUSPENDED';
export type ActorType = 'system' | 'user' | 'admin' | 'provider';

/**
 * Allowed moves. Anything not listed is refused, and the refusal is a bug in the caller, not a user error.
 * VERIFIED is only reachable from IN_PROGRESS (automated) or UNDER_REVIEW (reviewer).
 * Reinstating a suspended record goes back to VERIFIED, but never past its expiry (checked by the caller).
 */
const T: Record<Status, Status[]> = {
  PENDING: ['IN_PROGRESS'],
  IN_PROGRESS: ['VERIFIED', 'UNDER_REVIEW', 'FAILED'],
  UNDER_REVIEW: ['VERIFIED', 'FAILED'],
  VERIFIED: ['EXPIRED', 'SUSPENDED'],
  SUSPENDED: ['VERIFIED', 'EXPIRED'],
  FAILED: [],
  EXPIRED: [],
};

export const canTransition = (from: Status, to: Status) => T[from].includes(to);

export class IllegalTransition extends Error {
  constructor(public from: Status, public to: Status) {
    super(`illegal verification transition ${from} -> ${to}`);
  }
}
export function assertTransition(from: Status, to: Status) {
  if (!canTransition(from, to)) throw new IllegalTransition(from, to);
}

/** Terminal states can only be left by starting a new verification, which supersedes the old row. */
export const isTerminal = (s: Status) => s === 'FAILED' || s === 'EXPIRED';
export const isOpen = (s: Status) => s === 'PENDING' || s === 'IN_PROGRESS' || s === 'UNDER_REVIEW';

/** Which events other services may react to when a status is entered. */
export const EVENT_FOR: Partial<Record<Status, string>> = {
  VERIFIED: 'verification.verified',
  FAILED: 'verification.failed',
  UNDER_REVIEW: 'verification.under_review',
  EXPIRED: 'verification.expired',
  SUSPENDED: 'verification.suspended',
};
