# Architecture

A modular monolith: one deployable, with the parts that will change behind small interfaces.

```
                 citizen app                       reviewers                 other services
                      |                                |                           |
              /v1/*  (session)                 /admin/v1/* (role)          /internal/v1/* (service key)
                      |                                |                           |
   +------------------+--------------------------------+---------------------------+--------+
   |  http/           routes, validation (zod), error mapping, rate limits, idempotency        |
   +------------------+--------------------------------+---------------------------+--------+
   |  services/       phone  sessions  devices  idv  verification  admin  internal            |
   +----------+-------+---------+----------+---------------+-----------------+---------------+
   | domain/  | policy (pure)   | lifecycle (pure)        | lib/ audit, crypto, kv, errors    |
   +----------+-----------------+-------------------------+-----------------------------------+
   |  providers/ (swappable)                                                                   |
   |    PhoneVerifier : LocalOtpVerifier | TwilioVerifyVerifier      SmsGateway : console | http|
   |    IdvProvider   : MockIdvProvider  | IdswyftProvider                                     |
   |    RawStore      : FsRawStore       | S3RawStore   (wrapped by EvidenceVault: encrypts)   |
   |    Kv            : MemoryKv         | RedisKv       Db : node-postgres | PGlite             |
   +-------------------------------------------------------------------------------------------+
```

`domain/policy.ts` and `domain/lifecycle.ts` do no I/O. Everything that decides an outcome is a pure function, which is why it is exhaustively unit-tested.

## The journey and its states

```
PENDING --start--> IN_PROGRESS --+--> VERIFIED --> EXPIRED
   (account created by phone)    |        |  ^
                                 |        v  |
                                 |     SUSPENDED --> EXPIRED
                                 +--> UNDER_REVIEW --> VERIFIED | FAILED
                                 +--> FAILED
```

`lifecycle.ts` lists exactly these moves and a test asserts that every other pair is refused. `FAILED` and `EXPIRED` are terminal for that record: a new attempt creates a new record and marks the old one superseded, so history is never lost and a user always has exactly one current record (enforced by a partial unique index, not just application code).

All status changes go through one function, `transition()`, which locks the row, checks the move, and writes the new state, the transition history, the audit entry and the outbox event in the same database transaction.

## Decision flow

1. The citizen finishes the selfie. `finalizeIdv()` is called, either from that request, from a provider webhook, or from the reconciliation timer.
2. It **fetches** the result from the provider (`getResult`), normalises it to `NormalizedIdvResult`, and hands it to the policy engine with context we own: was the phone verified, how strong is the bound device, is this document number already held by someone else.
3. `runChecks` produces one `PASS`/`FAIL`/`INCONCLUSIVE` per check: `phone_verified`, `device_bound`, `document_supported`, `document_not_expired`, `required_fields`, `document_consistency`, `liveness`, `face_match`, `duplicate_document`.
4. `decide` turns them into a status: any *terminal* failure gives `FAILED`; otherwise any non-pass gives `UNDER_REVIEW`; otherwise `VERIFIED`. Assurance is `enhanced` for a device-bound passkey and `standard` for a cloud-synced one.
5. Inside one transaction (with a per-document advisory lock, so two people submitting the same document at once cannot both win): every check is stored with provider and policy versions, identity is stored encrypted (only if not `FAILED`), the transition is made, a review case is opened if needed, evidence deletion is scheduled, the audit entry is written.

Running step 2-5 twice for one session is harmless: the second run finds the session already decided.

## Trust boundaries

| Boundary | Rule |
|---|---|
| Provider to us | A webhook's signature is checked over the raw bytes; its event id is recorded so replays are ignored; its content only tells us *which* session to re-fetch. The provider's own verdict is stored as evidence and never consulted. |
| Citizen to us | Bearer session (only a hash stored). Phone proof makes a session; a passkey check "unlocks" starting verification and adding devices, and expires after 30 minutes. |
| Reviewer to us | Password with lockout, role checked on every call. Viewing a case or an image writes an audit entry naming the reviewer. |
| Other services to us | A service key reads assurance and events. The internal API has no field that could carry a name, phone or document number. |
| Operator to us | Config validation refuses unsafe production combinations. |

## Data model (19 tables)

- `users`: opaque id, phone as keyed hash (lookup) + ciphertext (contact) + last four (display), WebAuthn handle.
- `verifications` + `verification_transitions`: the record and its full history. `check_results`: every check outcome, with versions. `review_cases`.
- `devices`: credential, public key, counter, `binding_strength` (`device_bound` | `synced_passkey`), status.
- `user_sessions`, `admin_users`, `admin_sessions`: tokens stored as hashes.
- `idv_sessions`: one provider attempt, with a snapshot of the phone proof and device strength at the time. `evidence`: pointer, hash, size and deletion schedule for each encrypted image.
- `identities`: the extracted fields as one encrypted blob (bound to its verification id), plus a keyed document fingerprint and the document expiry.
- `audit_log` + `audit_head`: hash-chained, append-only. `domain_events`: the outbox. `webhook_receipts`, `idempotency_keys`, `consents`, `schema_migrations`.

## Cryptography

One 32-byte master key; everything else is derived with HKDF-SHA256 per purpose (`enc`, `hmac:phone`, `hmac:doc`, `hmac:otp`, secrets). AES-256-GCM with a fresh 12-byte nonce, and the record identity is bound in as additional authenticated data, so a ciphertext copied onto another record fails to decrypt. Ciphertexts carry a `v1.` prefix so a future key scheme can coexist. OTP codes are never stored, only a keyed hash.

## Audit log

Each row stores the hash of the previous row over a canonical form of its own fields. `GET /admin/v1/audit/verify` recomputes the chain and reports the first broken row. Tests confirm it detects an edited row, a deleted row and truncation of the newest rows. **Limit:** someone with full database write access can recompute the whole chain. It is tamper-*evident* against partial tampering, not tamper-proof. Periodically copying the head hash somewhere the database admin cannot write closes that gap (see PRODUCTION_READINESS).

## Concurrency decisions

- Challenges and one-time codes use atomic read-and-delete (`GETDEL` on Redis), so a replay cannot win a race.
- The liveness step is claimed with a conditional update before calling the provider, so a double tap sends one selfie.
- Duplicate detection takes `pg_advisory_xact_lock` on the document fingerprint inside the deciding transaction.
- Migrations take an advisory lock, so replicas starting together take turns (a test runs five at once).
- Background jobs take a short lease in the key-value store, so extra replicas don't repeat them.
