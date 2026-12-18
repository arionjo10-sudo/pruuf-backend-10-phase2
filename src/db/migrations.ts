import type { Db } from './index.js';

/**
 * Data model notes
 *  - users.id is the opaque, stable reference. Phone, document and device are attached to it, never encoded in it.
 *  - verifications are attempts; users never lose history. One non-superseded row per user is "current".
 *  - Identity fields are AES-GCM encrypted in identities.payload_enc. Phone is stored as a keyed hash
 *    (lookup) plus ciphertext (contact) plus last four digits (display).
 *  - check_results keep every check outcome with provider and policy versions, separate from the decision.
 *  - audit_log is hash-chained. domain_events is an outbox other services can read (Phase 2 seam).
 */
const INIT = `
CREATE TABLE users (
  id text PRIMARY KEY,
  phone_hash text NOT NULL UNIQUE,
  phone_enc text NOT NULL,
  phone_last4 text NOT NULL,
  webauthn_handle text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE consents (
  id uuid PRIMARY KEY,
  phone_hash text NOT NULL,
  notice_version text NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE verifications (
  id uuid PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  status text NOT NULL CHECK (status IN ('PENDING','IN_PROGRESS','VERIFIED','UNDER_REVIEW','FAILED','EXPIRED','SUSPENDED')),
  assurance_level text,
  decision_basis text CHECK (decision_basis IN ('automated','manual_review')),
  policy_version text,
  reason_codes jsonb NOT NULL DEFAULT '[]',
  overridable boolean NOT NULL DEFAULT false,
  device_binding_strength text,
  decided_at timestamptz,
  verified_at timestamptz,
  expires_at timestamptz,
  superseded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_current_verification ON verifications(user_id) WHERE superseded_at IS NULL;
CREATE INDEX idx_verifications_status ON verifications(status, updated_at DESC);

CREATE TABLE verification_transitions (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  verification_id uuid NOT NULL REFERENCES verifications(id),
  from_status text,
  to_status text NOT NULL,
  actor_type text NOT NULL,
  actor_id text,
  reason_codes jsonb NOT NULL DEFAULT '[]',
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE devices (
  id uuid PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  credential_id text NOT NULL UNIQUE,
  public_key text NOT NULL,
  counter bigint NOT NULL DEFAULT 0,
  transports jsonb NOT NULL DEFAULT '[]',
  backup_eligible boolean NOT NULL,
  backed_up boolean NOT NULL,
  aaguid text,
  binding_strength text NOT NULL CHECK (binding_strength IN ('device_bound','synced_passkey')),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','REVOKED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX idx_devices_user ON devices(user_id);

CREATE TABLE user_sessions (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  phone_verified_at timestamptz NOT NULL,
  device_id uuid REFERENCES devices(id),
  device_authenticated_at timestamptz,
  revoked_at timestamptz
);

CREATE TABLE idv_sessions (
  id uuid PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  verification_id uuid NOT NULL REFERENCES verifications(id),
  provider text NOT NULL,
  provider_ref text,
  document_type text NOT NULL,
  country_code text NOT NULL,
  status text NOT NULL CHECK (status IN ('CREATED','AWAITING_BACK','AWAITING_LIVENESS','PROCESSING','DECIDED')),
  phone_verified_at timestamptz NOT NULL,
  device_id uuid REFERENCES devices(id),
  device_binding_strength text,
  device_authenticated_at timestamptz,
  front_at timestamptz,
  back_at timestamptz,
  liveness_at timestamptz,
  finalized_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX idx_idv_provider_ref ON idv_sessions(provider, provider_ref);
CREATE INDEX idx_idv_user ON idv_sessions(user_id, created_at DESC);

CREATE TABLE evidence (
  id uuid PRIMARY KEY,
  idv_session_id uuid NOT NULL REFERENCES idv_sessions(id),
  kind text NOT NULL CHECK (kind IN ('document_front','document_back','selfie')),
  storage_key text NOT NULL,
  sha256 text NOT NULL,
  mime text NOT NULL,
  size_bytes integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  delete_after timestamptz,
  deleted_at timestamptz
);

CREATE TABLE identities (
  verification_id uuid PRIMARY KEY REFERENCES verifications(id),
  user_id text NOT NULL REFERENCES users(id),
  payload_enc text NOT NULL,
  document_type text,
  document_country text,
  doc_fingerprint text,
  doc_expiry date,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_identities_fp ON identities(doc_fingerprint);

CREATE TABLE check_results (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  verification_id uuid NOT NULL REFERENCES verifications(id),
  check_key text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('PASS','FAIL','INCONCLUSIVE')),
  terminal boolean NOT NULL DEFAULT false,
  overridable boolean NOT NULL DEFAULT false,
  reason text,
  detail jsonb NOT NULL DEFAULT '{}',
  provider text,
  provider_version text,
  model_versions jsonb NOT NULL DEFAULT '{}',
  policy_version text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_checks_ver ON check_results(verification_id);

CREATE TABLE review_cases (
  id uuid PRIMARY KEY,
  verification_id uuid NOT NULL REFERENCES verifications(id),
  opened_at timestamptz NOT NULL DEFAULT now(),
  reason_codes jsonb NOT NULL DEFAULT '[]',
  overridable boolean NOT NULL,
  resolved_at timestamptz,
  resolution text,
  reviewer_id uuid,
  reviewer_reason_code text,
  note text
);

CREATE TABLE admin_users (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  role text NOT NULL CHECK (role IN ('reviewer','admin','auditor')),
  password_hash text NOT NULL,
  failed_attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE admin_sessions (
  token_hash text PRIMARY KEY,
  admin_id uuid NOT NULL REFERENCES admin_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE TABLE audit_log (
  seq integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts timestamptz NOT NULL,
  actor_type text NOT NULL,
  actor_id text,
  action text NOT NULL,
  subject_type text,
  subject_id text,
  detail jsonb NOT NULL DEFAULT '{}',
  prev_hash text NOT NULL,
  hash text NOT NULL
);
CREATE TABLE audit_head (id integer PRIMARY KEY CHECK (id = 1), hash text NOT NULL);
INSERT INTO audit_head (id, hash) VALUES (1, 'GENESIS');

CREATE TABLE domain_events (
  seq integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ts timestamptz NOT NULL DEFAULT now(),
  type text NOT NULL,
  subject_id text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'
);

CREATE TABLE webhook_receipts (
  provider text NOT NULL,
  event_id text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, event_id)
);

CREATE TABLE idempotency_keys (
  scope text NOT NULL,
  key_hash text NOT NULL,
  request_hash text NOT NULL,
  status_code integer,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, key_hash)
);
`;

/** A document that failed for a document-related reason cannot be used again by the same person. */
const DOC_BLOCKS = `
CREATE TABLE document_blocks (
  id uuid PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id),
  document_type text NOT NULL,
  doc_fingerprint text,
  reason_code text NOT NULL,
  verification_id uuid REFERENCES verifications(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  lifted_at timestamptz,
  lifted_by uuid,
  lift_note text
);
CREATE INDEX idx_doc_blocks_user ON document_blocks(user_id) WHERE lifted_at IS NULL;
CREATE INDEX idx_doc_blocks_fp ON document_blocks(doc_fingerprint) WHERE lifted_at IS NULL;
CREATE INDEX idx_verifications_failed ON verifications(decided_at DESC) WHERE status = 'FAILED';
`;

/** A person who failed can ask a human to look again. One appeal per attempt; an overturn grants one free retry. */
const APPEALS = `
CREATE TABLE appeals (
  id uuid PRIMARY KEY,
  verification_id uuid NOT NULL UNIQUE REFERENCES verifications(id),
  user_id text NOT NULL REFERENCES users(id),
  note text,
  reason_codes jsonb NOT NULL DEFAULT '[]',
  hard boolean NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  due_at timestamptz NOT NULL,
  resolved_at timestamptz,
  resolution text CHECK (resolution IN ('overturned','upheld')),
  reviewer_id uuid,
  reviewer_reason_code text,
  reviewer_note text,
  retry_used_at timestamptz
);
CREATE INDEX idx_appeals_open ON appeals(due_at) WHERE resolved_at IS NULL;
CREATE INDEX idx_appeals_user ON appeals(user_id);
`;

/**
 * Assisted verification: a member of staff helps a person who cannot use the app alone, on a branch device.
 * The person still proves their phone and consents themselves; the staff member stands in for device binding.
 */
const ASSIST = `
CREATE TABLE assist_codes (
  code_hash text PRIMARY KEY,
  admin_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  user_id text
);
ALTER TABLE user_sessions ADD COLUMN assisted_by uuid;
ALTER TABLE idv_sessions ADD COLUMN assisted_by uuid;
CREATE INDEX idx_idv_assisted ON idv_sessions(assisted_by) WHERE assisted_by IS NOT NULL;
`;

const STAFF_SECURITY = `
ALTER TABLE admin_users ADD COLUMN mfa_secret_enc text;
ALTER TABLE admin_users ADD COLUMN mfa_enabled_at timestamptz;
ALTER TABLE admin_users ADD COLUMN mfa_last_step bigint;
ALTER TABLE admin_users ADD COLUMN password_changed_at timestamptz;
ALTER TABLE admin_sessions ADD COLUMN last_seen_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE admin_sessions ADD COLUMN mfa_ok boolean NOT NULL DEFAULT true;
ALTER TABLE admin_sessions ADD COLUMN revoked_at timestamptz;
CREATE TABLE admin_resets (
  id uuid PRIMARY KEY,
  admin_id uuid NOT NULL REFERENCES admin_users(id),
  code_hash text NOT NULL,
  created_by uuid NOT NULL REFERENCES admin_users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE INDEX admin_resets_admin ON admin_resets (admin_id);
`;

const SECURITY_ALERTS = `
CREATE TABLE security_alerts (
  id uuid PRIMARY KEY,
  kind text NOT NULL,
  severity text NOT NULL,
  subject text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  count integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  acked_at timestamptz,
  acked_by uuid REFERENCES admin_users(id),
  ack_note text
);
CREATE INDEX security_alerts_open ON security_alerts (acked_at, last_seen_at DESC);
CREATE INDEX security_alerts_dedupe ON security_alerts (kind, subject, last_seen_at DESC);
`;
const DUPLICATE_REVIEW = `
ALTER TABLE review_cases ADD COLUMN holder_user_id text;
`;

export const MIGRATIONS: { id: string; sql: string }[] = [
  { id: '001_init', sql: INIT },
  { id: '002_document_blocks', sql: DOC_BLOCKS },
  { id: '003_appeals', sql: APPEALS },
  { id: '004_assisted', sql: ASSIST },
  { id: '005_staff_security', sql: STAFF_SECURITY },
  { id: '006_security_alerts', sql: SECURITY_ALERTS },
  { id: '007_duplicate_review', sql: DUPLICATE_REVIEW },
];

export async function migrate(db: Db): Promise<string[]> {
  // Even IF NOT EXISTS races when several replicas start at once, so creating the bookkeeping table takes the lock too.
  await db.exec('SELECT pg_advisory_xact_lock(727274);\nCREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());');
  const done = new Set((await db.query<{ id: string }>('SELECT id FROM schema_migrations')).rows.map((r) => r.id));
  const applied: string[] = [];
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    try {
      // The lock is held until this transaction ends, so replicas starting together take turns.
      await db.exec(`SELECT pg_advisory_xact_lock(727274);\n${m.sql}\nINSERT INTO schema_migrations (id) VALUES ('${m.id}');`);
      applied.push(m.id);
    } catch (e) {
      // If a replica that held the lock finished first, ours fails and rolls back. That is fine: confirm and move on.
      const now = await db.query('SELECT 1 FROM schema_migrations WHERE id = $1', [m.id]);
      if (!now.rowCount) throw e;
    }
  }
  return applied;
}
