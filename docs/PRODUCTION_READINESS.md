# Production readiness

What stands between this and real users. Ordered roughly by how much it could hurt.

## Must do before a pilot

1. **Run the Idswyft adapter against a real sandbox.** It was written from Idswyft's published routes; their docs don't give a full result schema, the signature encoding or the webhook body. Check what actually comes back for a good document, a bad one and an expired one, then tighten `src/providers/idv/idswyft.ts` and its tests to the real shapes. Until you do, real documents will mostly land in manual review (the safe direction, but a poor experience). Also confirm Idswyft's own data-handling terms, since document images pass through it.
2. **Confirm SMS delivery to Trinidad and Tobago numbers** on the networks your users use, with whichever provider or carrier gateway you pick. Check sender-id rules, delivery speed, and cost per code. The OTP limits (5 per number per hour, 20 per IP per hour) are defaults; tune them to real traffic.
3. **Add MFA or SSO for staff.** Admin login is email and password with lockout. Reviewers can see identity documents. That deserves a second factor, or put the admin routes behind your organisation's SSO or a VPN.
4. **Decide data retention and a legal basis, with advice.** Defaults: evidence 30 days, verification 730 days (never beyond the document's own expiry), consents kept. The code is a mechanism; the policy is a decision for you and your counsel, including what the privacy notice (`NOTICE_VERSION` in `services/phone.ts`) must say.
5. **Build and run the Docker image** (it was never built here) and deploy behind TLS with `TRUST_PROXY=true` so rate limits see real client addresses. Use managed PostgreSQL with backups and Redis with a password.
6. **Back up and protect `MASTER_KEY`.** Losing it makes every stored identity and image unreadable. Keep it in a secret manager, not in `.env` on a server.

## Should do

7. **Anchor the audit chain.** Copy the head hash (`audit_head`) somewhere the database administrator can't write (a write-once bucket, a separate system) on a schedule. Without that, someone with full database access could rewrite the whole chain consistently.
8. **Load test, and a security review or penetration test.** Nothing here has been load tested. The limiter is a fixed window (a client can burst at a window boundary).
9. **Monitoring and alerts.** Useful signals: OTP send/verify failure ratio, `webhook.rejected` audit entries, `device.counter_regression`, jobs failing, reviewer queue age, readiness failures. Logs are structured JSON with the `Authorization` and signature headers redacted.
10. **Per-service API scopes** for `/internal/v1` once more than one consumer exists (see PHASE2_SEAMS).
11. **S3 evidence store.** Untested. Needs `npm i @aws-sdk/client-s3`. Use a bucket with no public access and server-side encryption on top of the application-level encryption already applied.

## Known limits, by design or by omission

- **Passkey attestation is `none`.** We can tell a device-bound passkey from a cloud-synced one (by the authenticator's backup flags), but we cannot prove it is genuine hardware. `enhanced` assurance means "bound to one device as far as the authenticator reports", not "attested secure element".
- **First-device binding relies on the phone proof.** Someone who controls a number (SIM swap) *before the legitimate user binds a device* could bind their own. After a device exists, adding another needs a fresh check of the first, and that is tested. Mitigations if this matters: require the first binding to happen alongside the document step, or add an out-of-band check.
- **Liveness and face matching quality belong to the provider.** The mock decides by scenario, not by looking at images. Measure the real provider's false accept and reject rates on your population.
- **Duplicate detection** is by normalised document number plus country and type, keyed-hashed. It stops one document being used by two people. It does not detect the same face on different documents.
- **No key rotation tooling.** See PHASE2_SEAMS.
- **Mock-only behaviours** (`test` scenarios, `/dev/*`, `OTP_FIXED_CODE`, console SMS) are blocked in production by config validation, and a test asserts it.
- **Single region, single master key, one database.** No multi-region or disaster-recovery design is included.
- **Rate limits and lockouts are per number and per IP**, so a shared mobile-carrier address can be throttled together. Watch for that in the field.

## How it was tested

195 automated tests, on in-process PostgreSQL and on real PostgreSQL 16, plus the Redis store against a real `redis-server`. Areas: policy and lifecycle (exhaustive), OTP and sessions, WebAuthn with a software authenticator (including cloned-authenticator detection, wrong origin, wrong relying party, replay), every ID scenario, webhook signature, replay, forced-outcome and lost-webhook recovery, duplicate-document races, idempotency, RBAC, review overrides and the non-overridable guard, expiry and retention jobs, audit-chain tampering, encryption binding, config guards, both provider adapters against mocked HTTP, and concurrent migrations.

Testing found and fixed real defects during the build, for example: a PGlite row-count difference that would have silently disabled duplicate detection in development, a race creating the migrations table when replicas start together, and a `.env` template whose trailing comment Docker Compose would have turned into a webhook secret.
