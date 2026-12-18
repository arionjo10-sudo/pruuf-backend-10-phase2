import type { Ctx } from './context.js';
import { createAdmin, type Role } from './services/admin.js';

/** Development-only demo staff. Never created in production (the config loader refuses DEV_SEED_ADMINS there). */
export const DEV_STAFF_PASSWORD = 'pruuf-demo-pass-1';
export const DEV_STAFF: { email: string; name: string; role: Role }[] = [
  { email: 'reviewer@pruuf.test', name: 'Demo Reviewer', role: 'reviewer' },
  { email: 'admin@pruuf.test', name: 'Demo Admin', role: 'admin' },
];

export async function seedDevStaff(ctx: Ctx) {
  if (ctx.cfg.NODE_ENV === 'production') throw new Error('refusing to seed demo staff in production');
  for (const s of DEV_STAFF) {
    const exists = (await ctx.db.query('SELECT 1 FROM admin_users WHERE email = $1', [s.email])).rows.length > 0;
    if (!exists) await createAdmin(ctx, { ...s, password: DEV_STAFF_PASSWORD });
  }
}
