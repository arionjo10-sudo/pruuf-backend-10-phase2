# API reference

JSON over HTTPS. Errors always look like this, with the same `requestId` in the `x-request-id` response header:

```json
{ "error": { "code": "OTP_INVALID", "message": "That code is not right.", "requestId": "…", "attemptsLeft": 2 } }
```

`429` responses carry a `Retry-After` header. Messages are written for the citizen; **branch on `code`, not on `message`.**

Three audiences, three kinds of credential, all sent as `Authorization: Bearer <token>`:

| Prefix | Who | Credential |
|---|---|---|
| `/v1` | Citizen app | Session token from `otp/verify` |
| `/admin/v1` | Staff | Session token from `login` (8 hours) |
| `/internal/v1` | Other services | A key from `SERVICE_API_KEYS` |

POST endpoints marked **idempotent** honour an `Idempotency-Key` header (8-128 chars). Same key and body returns the first answer without redoing the work; same key with a different body is a `422`.

## Citizen: `/v1`

### Phone

**`GET /v1/notice`** returns `{ "version": "privacy-notice-2026-5", "evidenceRetentionDays": 30 }`. Public. The app uses it so the notice shows the real photo-retention period.

**`POST /v1/auth/otp/request`** `{ "phone": "868 555 0142", "consent": true, "noticeVersion": "privacy-notice-2026-5" }`. `noticeVersion` is optional; if sent and not the current version the server answers 409 `NOTICE_VERSION_MISMATCH`. Missing consent answers 400 `CONSENT_REQUIRED`.
Accepts common local formats. Returns `{ challengeId, maskedPhone, expiresInSec, resendAfterSec, codeLength }`. Identical for known and unknown numbers.
Errors: `INVALID_PHONE`, `CONSENT_REQUIRED`, `OTP_RESEND_TOO_SOON`, `OTP_SEND_LIMIT`, `OTP_LOCKED`, `RATE_LIMITED`.

**`POST /v1/auth/otp/verify`** `{ "challengeId": "<uuid>", "code": "123456" }`
Returns `{ userId, created, sessionToken, sessionExpiresAt, status }`. The first call for a number creates the account.
Errors: `OTP_INVALID` (with `attemptsLeft`), `OTP_EXPIRED`, `OTP_LOCKED` (after 3 wrong tries), `INVALID_CODE_FORMAT`.

**`POST /v1/auth/logout`** → `{ ok: true }`

**`GET /v1/me`** → `{ userId, status, devices: [{ id, bindingStrength, createdAt, lastUsedAt }], deviceSignedIn }`

### Device passkey (WebAuthn)

Feed the `options` response straight to `navigator.credentials.create()` / `.get()` (or the native equivalent) and post the result back.

| Call | Body | Returns |
|---|---|---|
| `POST /v1/devices/register/options` | none | WebAuthn creation options. `STEP_UP_REQUIRED` if a device already exists and wasn't just checked |
| `POST /v1/devices/register/verify` | `{ response }` | `{ deviceId, bindingStrength }` where strength is `device_bound` or `synced_passkey` |
| `POST /v1/devices/auth/options` | none | WebAuthn request options for the account's devices. `NO_DEVICE` if none |
| `POST /v1/devices/auth/verify` | `{ response }` | `{ deviceId, bindingStrength }`, and marks this session as device-checked for 30 minutes |

Errors: `CHALLENGE_EXPIRED` (challenges are single-use, 5 minutes), `DEVICE_REGISTRATION_FAILED`, `DEVICE_ALREADY_REGISTERED`, `UNKNOWN_DEVICE`, `DEVICE_AUTH_FAILED`, `DEVICE_REVOKED` (the authenticator's counter went backwards, so the device was disabled).

### ID verification

**`POST /v1/verification/start`** (idempotent) `{ "documentType": "national_id" | "permit" | "passport" }`
Needs a bound device **and** a device check in the last 30 minutes. Returns `{ idvSessionId, nextStep: "front", needsBack }`.
Errors: `DEVICE_REQUIRED`, `STEP_UP_REQUIRED`, `VERIFICATION_ACTIVE`, `IDV_ATTEMPT_LIMIT` (`IDV_ATTEMPTS_PER_DAY`, default 3), `DOCUMENT_BLOCKED` (403: this document type was declined for this person before).
`GET /v1/me` includes `blockedDocuments`, a list of document types the person can no longer use.
In development only, a `test: { scenario, profile }` object picks a mock outcome. Elsewhere it is refused (`TEST_OPTIONS_DISABLED`).

**`POST /v1/verification/:id/document/front`** and **`.../document/back`**, `multipart/form-data`, one field `file`, max 8 MB, JPEG/PNG/WebP (decided from the bytes).
Returns `{ nextStep: "back" | "liveness" }`. Passports have no back.
Errors: `IMAGE_TYPE`, `IMAGE_SIZE` (413), `IMAGE_REQUIRED`, `WRONG_STEP` (409).

**`POST /v1/verification/:id/liveness`**, `multipart/form-data`, field `file` (selfie) and optional field `metadata` (JSON from the capture SDK).
Returns `{ pending: false, status }` when decided immediately, or `{ pending: true }` when the provider will answer by webhook. In that case poll the next endpoint.

**`GET /v1/verification/:id`** → `{ session, status }`. If a result is ready but the webhook hasn't landed, this pulls it.
**`GET /v1/verification/status`** → the current status object.

### The status object

```json
{ "state": "VERIFIED", "assuranceLevel": "enhanced", "expiresAt": "…", "verifiedAt": "…", "message": null, "canRetry": false }
```

| `state` | Meaning for the app |
|---|---|
| `PENDING` | Phone proven; no ID attempt yet |
| `IN_PROGRESS` | An attempt is underway or awaiting the provider |
| `UNDER_REVIEW` | A person is checking. `message` explains; nothing for the citizen to do |
| `VERIFIED` | Done. `assuranceLevel` is `standard` (synced passkey), `enhanced` (device-bound) or `assisted` (done at a branch with a named staff member, no personal device) |
| `FAILED` | `message` says why in safe words; `canRetry` is true |
| `EXPIRED` | Time ran out or the document expired; verify again |
| `SUSPENDED` | On hold by staff; contact support |

The citizen never sees internal reason codes or which fraud signal fired. A duplicate document, for example, shows the same generic message as any other failure.

**`POST /v1/me/evidence/delete`** → `{ deleted }`. Deletes stored images now. The decision record and audit trail remain.

## Provider webhook

**`POST /v1/webhooks/idv`**, signed with `X-Idswyft-Signature` over the exact request bytes. Returns `{ processed, pending }`, `{ duplicate: true }` (replay) or `{ ignored: true }` (unknown session). Bad signature: `403 BAD_SIGNATURE`, and the attempt is audited. The body never decides the outcome; see ARCHITECTURE.

## Staff: `/admin/v1`

| Call | Roles | Notes |
|---|---|---|
| `POST /login` `{ email, password }` | all | `{ token, admin }`. Five wrong passwords lock the account for 15 minutes. Same answer for unknown emails |
| `GET /funnel` | reviewer, admin, auditor | `{ byStatus, openReviews }` |
| `GET /reviews?resolved=false` | reviewer, admin | Queue, **no personal data** |
| `GET /reviews/:id` | reviewer, admin | Decrypted identity, every check, evidence list. **Audited** |
| `GET /evidence/:id` | reviewer, admin | The image, `no-store`. **Audited** |
| `POST /reviews/:id/resolve` (idempotent) `{ decision: "approve" \| "reject", reasonCode, note }` | reviewer, admin | Note of 10+ characters required. `NOT_OVERRIDABLE` if the case holds a hard control. `ALREADY_RESOLVED` (409) |
| `GET /failures?limit=` | reviewer, admin | Every `FAILED` attempt, newest first, current or superseded: reasons, `severity`, `risk` (0–100), face/liveness/document scores, user's failure count, whether the document is now blocked; plus a `summary` (by reason, by severity, last 24 h, repeat users, active blocks). No personal data |
| `GET /failures/:verificationId` | reviewer, admin | Full investigation: staff explanations per reason, thresholds, every check with provider and model versions, transitions, session timeline, evidence list, review case, all of the user's attempts, document blocks. **Audited** |
| `POST /blocks/:id/lift` `{ note }` | admin | Lets the person use that document again. 10+ character note. **Audited** |
| `POST /users/:userId/suspend` `{ reason }` | admin | Revokes the user's sessions. 10+ character reason |
| `POST /users/:userId/reinstate` `{ reason }` | admin | Returns to `VERIFIED`, or `EXPIRED` if its time has passed |
| `POST /users/lookup` `{ phone }` | admin | Finds an opaque id by phone. Audited |
| `GET /audit?limit=&before=` | admin, auditor | Newest first |
| `GET /audit/verify` | admin, auditor | `{ ok, checked, brokenAtSeq? }` |

An illegal state change (for example suspending something already suspended) returns `409 ILLEGAL_STATE`.

## Internal: `/internal/v1`

**`GET /internal/v1/users/:userId/assurance`**

```json
{ "userId": "PRF-…", "status": "VERIFIED", "verified": true, "assuranceLevel": "enhanced",
  "decisionBasis": "automated", "policyVersion": "pruuf-policy-1.0", "verifiedAt": "…", "expiresAt": "…",
  "boundDevices": 1, "strongestBinding": "device_bound", "scope": "internal_verified_user_record" }
```

`verified` is computed against the clock at request time, so a record past its expiry reports `false` even if the expiry job hasn't run yet. No name, phone, date of birth or document number is ever returned.

**`GET /internal/v1/events?after=<seq>&limit=100`** → `{ events: [{ seq, at, type, userId, payload }], nextCursor }`
Ordered and resumable: store the last `seq` you handled and pass it back. Delivery is at-least-once, so make handlers idempotent. Types: `user.created`, `device.bound`, `verification.verified`, `verification.failed`, `verification.under_review`, `verification.expired`, `verification.suspended`.

## Internal reason codes

These appear in the audit log, the review queue and the events feed, never to citizens.

Terminal (cannot be overridden): `PHONE_NOT_VERIFIED`, `DEVICE_NOT_BOUND`, `DEVICE_BINDING_TOO_WEAK`, `DOCUMENT_UNSUPPORTED`, `COUNTRY_NOT_ALLOWED`, `DOCUMENT_EXPIRED`, `LIVENESS_FAILED`, `FACE_MISMATCH`, `DUPLICATE_DOCUMENT`, `DOCUMENT_BLOCKED` (a document already declined for this person).
Reviewable: `COUNTRY_UNREADABLE`, `DOCUMENT_TYPE_MISMATCH`, `EXPIRY_UNREADABLE`, `FIELDS_UNREADABLE`, `DOCUMENT_INCONSISTENT`, `DOCUMENT_NEEDS_REVIEW`, `DOCUMENT_CHECK_MISSING`, `LIVENESS_MISSING`, `FACE_MATCH_LOW`, `FACE_MATCH_MISSING`.

## Bundled web client

With `SERVE_WEB=true` the same server also serves a client for the API above: the citizen app at `/` and the staff console at `/admin` (files in `web/`, plain JavaScript, no build step). Same origin means no CORS to configure, but the origin must be listed in `ALLOWED_ORIGINS` (it is `RP_ID`-bound for passkeys). It is a reference client: photos come from the device's camera or file picker, with no liveness SDK.

## Demo bank (fictional)

With `DEMO_BANK=true` (refused in production) the server also hosts Coralwind Bank, a made-up relying party, at `/bank`, `/bank/apply` and `/bank/decision`. `GET /bank/api/decision/:userId` stands in for the bank's own backend: it reads the same assurance record as `/internal/v1/users/:id/assurance` and answers `approved`, `pending` or `declined` with a fake account. The citizen app accepts `?partner=coralwind` and offers "Continue to Coralwind Bank" on the result screen. No account is opened.

## Other

`GET /healthz` (always 200 while the process is up), `GET /readyz` (503 if the database or Redis is unreachable). Neither is rate limited.
With `DEV_ENDPOINTS=true` only: `GET /dev/info` (mock scenarios, and the demo staff when `DEV_SEED_ADMINS=true`), `GET /dev/sms?phone=` returns the last message and code sent to a number; `POST /dev/idv/deliver` flushes the mock provider's pending webhooks.


## Appeals

A person who failed can ask a human to look again. One appeal per attempt.

**`POST /v1/verification/appeal`** `{ "note": "My ID photo is ten years old." }` (note optional, 500 characters). Needs a signed-in session whose current attempt is `FAILED`. Returns `{ state: "open", dueAt, overdue, message }`. Errors: 409 `NOTHING_TO_APPEAL`, 409 `APPEAL_EXISTS`.

`GET /v1/verification/status` on a failed attempt now also returns `canAppeal`, `appeal` (`state` open | overturned | upheld, `dueAt`, `overdue`, `retryAvailable`, `message`) and `freeRetry`. `canRetry` is false while an appeal is open, so a new attempt cannot bury the case. Reviewer notes and reason codes are never returned to the person.

Staff (reviewer or admin):

- `GET /admin/v1/appeals?resolved=true|false` returns the list plus `stats` (`open`, `overdue`, `overturned`, `upheld`, `overturnRate`). The dashboard funnel carries the same stats.
- `GET /admin/v1/appeals/:id` returns the note, reasons, checks, evidence ids and the person's other attempts. Opening it is audited.
- `POST /admin/v1/appeals/:id/resolve` `{ "decision": "overturn" | "uphold", "reasonCode", "note" }` (note at least 10 characters, `Idempotency-Key` supported).

**Overturn** lifts the document block that attempt caused and gives one free retry that is not counted against `IDV_ATTEMPTS_PER_DAY`. **Uphold** keeps the result. A hard control (duplicate or blocked document, suspected fraud, failed liveness) can only be overturned by an admin: a reviewer gets 403 `ADMIN_REQUIRED` and can still uphold. Target time is `APPEAL_TARGET_HOURS` (default 48).


## Assisted checks

For someone who cannot use the app alone. A reviewer or admin creates a single-use staff code (15 minutes) and opens the app on a branch device with `?assist=CODE`. The person still receives the text code on their own phone, types it, and ticks the consent box themselves.

- `POST /admin/v1/assist` returns `{ code: "MHXK-F7YW", expiresAt }`. Only a hash of the code is stored.
- `GET /v1/assist/:code` (public) returns `{ staffName, expiresAt }` so the app can show who is helping. 400 `ASSIST_CODE_INVALID` when expired, used or unknown.
- `POST /v1/auth/otp/verify` accepts `assistCode`. The code is checked before the text code is used up, and claimed in the same step. The session is marked assisted and lasts at most 30 minutes.
- An assisted session can start a check without a passkey. The device check passes as `staff_assisted`, the result is `assuranceLevel: "assisted"`, and the session records `assisted_by`. Every other control applies unchanged.
- The staff member who helped cannot resolve a review case or appeal for that check: 403 `OWN_ASSISTED_CASE`.
- `GET /v1/me` returns `assisted: { staffName }` for an assisted session. `GET /admin/v1/assisted` lists recent assisted checks and counts per staff member. Failed-verification rows carry `assistedBy`.

## Weak connections

- **Same photo twice is accepted.** Re-sending the exact bytes already stored for a step (a retry after a lost response) returns success with `repeated: true` instead of 409. A different photo for a step already done is still 409 `WRONG_STEP`. Only one selfie ever reaches the ID provider.
- **Unfinished checks resume.** `GET /v1/verification/current` returns `{ current: { idvSessionId, documentType, needsBack, nextStep: front | back | liveness | processing } }` or `{ current: null }`. `POST /v1/verification/start` with the same document type while a check is unfinished returns that check with `resumed: true`; it is not a new attempt and does not count against `IDV_ATTEMPTS_PER_DAY`. A different document type returns 409 `VERIFICATION_ACTIVE`.
- **In the browser** (`web/lowband.js`): photos are resized and compressed before upload (smaller still on a data-saver or 2G/3G connection, or when the person ticks "Send smaller photos"); a quick check warns about dark, glare, blurry or tiny photos but never blocks; uploads show progress and retry up to 4 times, waiting for the browser to come back online.


## Staff account security

`POST /admin/v1/login` `{email, password}` answers `{token, admin}`, or `{mfaRequired:true, challenge}` when the person has an authenticator app (no token yet), or `{token, admin, mfaSetupRequired:true}` when the deployment requires one and they have none (that session can only reach the setup routes; everything else answers 403 `MFA_SETUP_REQUIRED`). Limits: `ADMIN_LOGIN_IP_PER_15MIN` per address, `ADMIN_LOGIN_PER_EMAIL_15MIN` per address and email, plus the per-account lock (5 wrong passwords, 15 minutes). Over a limit: 429 `RATE_LIMITED`.

| Route | Who | What |
|---|---|---|
| `POST /admin/v1/login/mfa` `{challenge, code}` | public | Second step. Five wrong codes end the challenge. A code works once. |
| `POST /admin/v1/logout` | any staff | Revokes this session on the server. |
| `GET /admin/v1/me` | any staff | Name, role, `mfaEnabled`, `mfaRequired`, `mfaSetupRequired`. |
| `POST /admin/v1/password` `{current, next}` | any staff | Needs the current password, applies the policy, signs out every other session. |
| `POST /admin/v1/mfa/start`, `POST /admin/v1/mfa/confirm` `{code}` | any staff | Set up an authenticator app (RFC 6238, SHA-1, 30 s, 6 digits). The secret is stored encrypted. |
| `POST /admin/v1/reset` `{email, code, newPassword}` | public | Uses an administrator's one-time code. Every failure answers the same 400 `RESET_INVALID`. 10 per address and 5 per email in 15 minutes. |
| `GET /admin/v1/staff` | admin | Staff list with authenticator and lock state. |
| `POST /admin/v1/staff/:id/reset-code` | admin | One code, 12 characters, works once, 30 minutes, stored as a hash. Not for yourself. |
| `POST /admin/v1/staff/:id/reset-mfa` | admin | Clears a lost authenticator and signs the person out. Not for yourself. |
| `POST /admin/v1/staff/:id/disable` `{disabled}` | admin | Switches an account off and ends its sessions at once. |

There is no "forgot password" email. A mailed link can be intercepted, or poisoned through the Host header, and it tells an attacker which emails are staff. An administrator hands over a code in person instead.

Sessions: opaque random tokens, only the SHA-256 is stored; 8 hours at most; 30 idle minutes (`ADMIN_IDLE_MIN`); at most `ADMIN_MAX_SESSIONS` open at once (the oldest is revoked). Password policy: 12 to 200 characters, not a common password, not built from the person's email name.

Response headers on every answer: a Content-Security-Policy (scripts from this server only, no inline scripts, no framing), `Referrer-Policy: no-referrer`, `Permissions-Policy` (camera only for this site), and `Cache-Control: no-store` on `/v1`, `/admin/v1` and `/internal`. The server sets no cookies.


### Security alerts

- `GET /admin/v1/alerts?resolved=true|false` (administrator, auditor) returns `{ alerts: [{ id, kind, severity, subject, detail, count, firstSeen, lastSeen, resolved, resolvedBy, resolvedAt, note }] }`.
- `POST /admin/v1/alerts/:id/resolve` (administrator) body `{ note }` (at least 5 characters). 409 `ALREADY_RESOLVED` if closed already.
- `GET /admin/v1/funnel` now also returns `alerts: { open, high }`.
- New refusals: 429 `RATE_LIMITED` (number block or network), 429 `SMS_BUSY` (daily text budget reached), 429 `ACCOUNT_LOCKED` (that address only), 429 `EVIDENCE_LIMIT`, 429 `ASSIST_LIMIT`.


### Duplicate documents

A document already held by another account sends the new attempt to `UNDER_REVIEW` (reason `DUPLICATE_DOCUMENT`, not overridable by a reviewer). `GET /admin/v1/reviews/:id` then includes `duplicate: { holder, applicant, sameName, sameDateOfBirth }`. `POST /admin/v1/reviews/:id/resolve` on such a case needs an administrator (403 `ADMIN_ONLY` otherwise). Approving also needs `ownershipChecked: true` (400 `OWNERSHIP_CHECK_REQUIRED`) and a note of 20+ characters; it suspends the holder's verification (`DUPLICATE_OWNERSHIP_DISPUTE`). Rejecting blocks the document for the applicant.
