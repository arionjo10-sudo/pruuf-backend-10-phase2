import { randomUUID } from 'node:crypto';
import type { Ctx } from '../context.js';
import type { Queryable } from '../db/index.js';
import { audit } from '../lib/audit.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import type { AdminSession } from './admin.js';

export type AlertKind =
  | 'sms_pumping_suspected' | 'sms_budget_warning' | 'sms_budget_reached'
  | 'staff_password_spray' | 'evidence_bulk_view' | 'assist_volume' | 'duplicate_document';
export type AlertSeverity = 'low' | 'medium' | 'high';

/**
 * Raises a security alert for staff to read. The same kind on the same subject within an hour is one alert that
 * counts up, so an attack makes one line, not ten thousand. Details must never hold phone numbers or document data.
 */
export async function raiseAlert(ctx: Pick<Ctx, 'now'> & { db: Queryable }, kind: AlertKind, severity: AlertSeverity, subject: string, detail: Record<string, unknown> = {}) {
  const now = ctx.now();
  const since = new Date(now.getTime() - 3_600_000);
  const open = (await ctx.db.query<{ id: string }>('SELECT id FROM security_alerts WHERE kind = $1 AND subject = $2 AND acked_at IS NULL AND last_seen_at > $3 ORDER BY last_seen_at DESC LIMIT 1', [kind, subject, since])).rows[0];
  if (open) {
    await ctx.db.query('UPDATE security_alerts SET count = count + 1, last_seen_at = $2, detail = detail || $3::jsonb WHERE id = $1', [open.id, now, JSON.stringify(detail)]);
    return;
  }
  await ctx.db.query('INSERT INTO security_alerts (id, kind, severity, subject, detail, created_at, last_seen_at) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$6)', [randomUUID(), kind, severity, subject, JSON.stringify(detail), now]);
  await audit(ctx.db, { actorType: 'system', action: 'security.alert', subjectType: 'alert', subjectId: kind, detail: { severity, subject } });
}

export async function listAlerts(ctx: Ctx, resolved: boolean | undefined) {
  const where = resolved === undefined ? '' : resolved ? 'WHERE a.acked_at IS NOT NULL' : 'WHERE a.acked_at IS NULL';
  const { rows } = await ctx.db.query<any>(
    `SELECT a.*, au.name AS acked_name FROM security_alerts a LEFT JOIN admin_users au ON au.id = a.acked_by ${where} ORDER BY (a.acked_at IS NOT NULL), a.last_seen_at DESC LIMIT 200`,
  );
  return {
    alerts: rows.map((r) => ({
      id: r.id, kind: r.kind, severity: r.severity, subject: r.subject, detail: r.detail, count: r.count, firstSeen: r.created_at, lastSeen: r.last_seen_at,
      resolved: !!r.acked_at, resolvedBy: r.acked_name ?? null, resolvedAt: r.acked_at ?? null, note: r.ack_note ?? null,
    })),
  };
}

export async function openAlertCount(ctx: Ctx) {
  const r = (await ctx.db.query<{ n: string; h: string }>("SELECT count(*) AS n, count(*) FILTER (WHERE severity = 'high') AS h FROM security_alerts WHERE acked_at IS NULL")).rows[0]!;
  return { open: Number(r.n), high: Number(r.h) };
}

export async function acknowledgeAlert(ctx: Ctx, a: AdminSession, id: string, note: string) {
  if (note.trim().length < 5) throw badRequest('NOTE_REQUIRED', 'Write a short note about what you checked or did.');
  const r = await ctx.db.query('UPDATE security_alerts SET acked_at = $2, acked_by = $3, ack_note = $4 WHERE id = $1 AND acked_at IS NULL', [id, ctx.now(), a.adminId, note.trim()]);
  if (!r.rowCount) {
    const exists = (await ctx.db.query('SELECT 1 FROM security_alerts WHERE id = $1', [id])).rowCount;
    throw exists ? conflict('ALREADY_RESOLVED', 'This alert was already closed.') : notFound('Alert not found');
  }
  await audit(ctx.db, { actorType: 'admin', actorId: a.adminId, action: 'security.alert_closed', subjectType: 'alert', subjectId: id });
  return { ok: true };
}
