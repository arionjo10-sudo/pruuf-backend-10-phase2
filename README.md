# PRUUF Verify: Phase 1 backend

> **Phase 2 demo:** a browser-only simulation of a reusable credential, a demo wallet and two services that accept it now sits on top of the static demo. Run `npm run build:pages && python3 -m http.server 8080 -d docs`, open http://localhost:8080 and see [docs/PHASE2_DEMO.md](docs/PHASE2_DEMO.md). The Phase 1 backend is unchanged.

A working backend for the Phase 1 MVP: a person proves they control a phone number, binds their device with a passkey, proves a real ID document belongs to them through an ID-verification provider, and ends with an **internal verified-user record** with a stable opaque ID and an assurance level.

## Scope, stated once

Phase 1 ends at the internal verified-user record. There is **no** credential issuance, wallet, blockchain, Privado ID, government-source validation or AML screening here, and a verified user is **not** proof of regulatory KYC compliance. Phase 2 plugs in through the seams described in [docs/PHASE2_SEAMS.md](docs/PHASE2_SEAMS.md). Nothing in this codebase needs to be rewritten for that.

## What it does

| Step | What happens | How |
|---|---|---|
| 1. Phone | 6-digit code, 3 tries, resend and hourly limits, lockout | `local` OTP over any SMS gateway, or Twilio Verify |
| 2. Device | Passkey registered and later re-checked; second devices need a fresh check of the first | WebAuthn via `@simplewebauthn/server`. Hardware-bound vs cloud-synced is recorded |
| 3. Documents | Front, back (not for passports), live selfie. Images are type-checked from their bytes, encrypted, and stored | Idswyft adapter, or a scenario-driven mock |
| 4. Decision | Our own policy engine decides from provider *evidence*. The provider's verdict is never trusted | 9 named checks, versioned policy `pruuf-policy-1.0` |
| 5. Record | `VERIFIED` (with `standard` or `enhanced` assurance), `UNDER_REVIEW`, or `FAILED`, with history | Lifecycle state machine; one current record per user |
| 6. Operations | Reviewer queue, suspend/reinstate, audited evidence access, tamper-evident audit log | Admin API with three roles |
| 7. Downstream | Other services read assurance and subscribe to events, never seeing personal data | `/internal/v1` |

Key behaviours worth knowing:

- **Hard controls cannot be overridden by a person**: expired document, failed liveness, face far below threshold, duplicate document, unsupported document, no phone proof, no bound device. A reviewer can only approve soft doubts (borderline face match, unreadable fields, and similar).
- **A provider webhook is only a prompt to look.** We verify its signature over the raw bytes, record its event id so replays do nothing, then re-fetch the result from the provider and judge it ourselves. A validly signed "success" webhook cannot force a pass. A background job recovers lost webhooks.
- **Missing data fails closed.** If the provider returns nothing for a check, the check is inconclusive and the case goes to review. It never silently passes.
- **Opaque IDs.** `PRF-XXXX-XXXX-XXXX` encodes nothing about the phone, document or device.
- **Personal data is encrypted** (AES-256-GCM, keys derived from one master key). Phone numbers and document numbers are looked up by keyed hash. Failed attempts keep no identity data. Evidence images are deleted after 30 days by default, or immediately on request.

## Quick start (no Docker, no database to install)

Needs Node 22 or newer.

```bash
npm install
cp .env.example .env
sed -i.bak "s|^MASTER_KEY=.*|MASTER_KEY=$(openssl rand -base64 32)|" .env   # a .env file is not shell-expanded, so generate the key here
npm run dev
```

That runs PostgreSQL in-process (PGlite) with an in-memory key-value store, the mock ID provider and a console SMS gateway.

**Open http://localhost:8080** for the working web client (the first thing to try):

- `/` is the citizen app: phone code, a real passkey (fingerprint, face or screen lock), ID photos, selfie, result. In development a banner shows the text message the phone would get, and a small **DEV** pill at the top lets you pick the mock outcome (verified, sent to review, rejected, ...). "Use a sample picture" fills the photo steps without a real ID.
- `/admin` is the staff console, laid out like a SIEM: a live dashboard (outcome counts, severity mix, top failure reasons, event stream), a **Failed verifications** view with every declined attempt (severity, risk score, face/liveness/document scores, repeat users) and a full investigation page per attempt (why it failed, scores against thresholds, every check, session timeline, evidence, the user's other attempts, document blocks), the review queue, user lookup with suspend/reinstate, and the hash-chained event log. Demo accounts (development only, listed on the sign-in screen): `reviewer@pruuf.test` and `admin@pruuf.test`, password `pruuf-demo-pass-1`. The `auditor` role still exists for real staff; there is just no demo account for it.
- **One strike per document.** When an attempt fails for a reason about the document itself (`FACE_MISMATCH`, `DOCUMENT_EXPIRED`, `DOCUMENT_UNSUPPORTED`, `COUNTRY_NOT_ALLOWED`, `DUPLICATE_DOCUMENT`, `DOCUMENT_INCONSISTENT`) or a reviewer rejects it, that document type is blocked for that person. The app greys it out and the API refuses it (`DOCUMENT_BLOCKED`). The document's keyed fingerprint is kept too, so the same document declared as another type also fails. A liveness, device or phone failure is about the person, so it can be retried with the same document. Only an admin can lift a block, with a recorded reason.

- `/bank` is **Coralwind Bank, a fictional bank** for demos: choose a checking account, get sent to PRUUF Verify, come back to "You’ve been approved for Everyday Checking" with a pretend account page. The bank only asks PRUUF whether the person is verified (the same yes/no and assurance level a real bank would get from `/internal/v1`); it never sees the ID. Pending and declined outcomes have their own pages. Development only (`DEMO_BANK=true`, refused in production).
- `PHONE_ALLOW_US=true` also accepts US/Canada (+1) numbers, so you can test real texts with your own phone. Off by default; remove it before a Trinidad and Tobago launch.

Passkeys need `http://localhost` or `https://`, so trying it from a phone on your Wi-Fi needs an HTTPS tunnel. The same client is what you would host in production (`SERVE_WEB=true`), but see [docs/STATUS_AND_NEXT_STEPS.md](docs/STATUS_AND_NEXT_STEPS.md) for what it still lacks (a liveness SDK and a native app).

To drive the API without a browser, in a second terminal:

```bash
npm run demo -- http://localhost:8080 pass            # verified
npm run demo -- http://localhost:8080 expired         # failed, with citizen-safe wording
npm run demo -- http://localhost:8080 face_mismatch   # goes to manual review
```

Scenarios: `pass`, `expired`, `face_mismatch`, `face_reject`, `liveness_fail`, `unreadable`, `unsupported`, `duplicate`. Set `MOCK_IDV_ASYNC=true` to make the mock deliver results by signed webhook, as a real provider would.

To create your own staff account instead of the demo ones (and turn `DEV_SEED_ADMINS` off):

```bash
ADMIN_PASSWORD='at-least-12-characters' npm run admin:create -- you@example.com "Your Name" admin
curl -s localhost:8080/admin/v1/login -H 'content-type: application/json' \
  -d '{"email":"you@example.com","password":"at-least-12-characters"}'
```

## With Docker

```bash
cp .env.example .env
sed -i.bak "s|^MASTER_KEY=.*|MASTER_KEY=$(openssl rand -base64 32)|; s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 16)|" .env
docker compose up --build
```

Brings up the API, PostgreSQL 16 and Redis 7. See "What has and hasn't been verified" below: the Docker files were written carefully but not built in the environment this was produced in.

## Switching to real providers

All of this is configuration, not code. See `.env.example` for every variable.

- **Real SMS**: set `PHONE_PROVIDER=local` with `SMS_GATEWAY=http` and `SMS_HTTP_URL` pointing at your carrier's gateway (we `POST {to, body}`; adapt `src/providers/sms.ts` to its payload), or set `PHONE_PROVIDER=twilio_verify` with the three Twilio variables.
- **Real ID verification**: `IDV_PROVIDER=idswyft` with `IDSWYFT_BASE_URL`, `IDSWYFT_API_KEY`, `IDV_WEBHOOK_SECRET`. Point Idswyft's webhook at `POST /v1/webhooks/idv`. **Read the warning below first.**
- **Evidence in S3 or MinIO**: `EVIDENCE_STORE=s3` plus the `S3_*` variables, and `npm i @aws-sdk/client-s3`.

The app refuses to start in production with the mock provider, console SMS, a fixed OTP code, dev endpoints, no Redis, an embedded database, or a localhost relying party.

## Tests

```bash
npm test         # 206 tests on in-process PostgreSQL, includes a real redis-server if installed
npm run test:pg  # the same suite on real PostgreSQL: TEST_PG_ADMIN_URL=postgres://user@host:5432/postgres npm run test:pg
npm run typecheck
```

A real-browser check of the web client (Chrome's virtual authenticator, so no fingerprint needed) is in `scripts/e2e-browser.py`. It needs `pip install playwright` and a running dev server; see the header of the file.

The passkey tests use a software authenticator that produces genuine, signed WebAuthn responses, so the server's real verification code runs, including counter-regression detection for cloned authenticators.

## What has and hasn't been verified

**Verified by running it:**
- Full suite green on in-process PostgreSQL and on real PostgreSQL 16.
- The Redis store against a real `redis-server`, including atomic one-time reads and counters under concurrency.
- Five replicas migrating one real PostgreSQL at the same time.
- The built server, started from a production-only dependency install, on real PostgreSQL and Redis, driven with `curl`.
- The compose file parses and fails loudly when secrets are missing.
- The web client in real Chrome with a real (virtual) passkey: verified, rejected and sent-to-review journeys, the Coralwind bank journey (approved, declined, on hold then approved after review), then a reviewer approving the case with its evidence images, an admin suspending the user (which signs the citizen out), and the audit chain verifying. Not yet tried on real phones or with a real camera.

**Written but not verified against the real thing. Do these before pilot:**
- **Idswyft.** The adapter follows Idswyft's published routes and headers, but their docs do not give a complete result schema, the signature encoding, or the webhook body. The adapter reads several plausible field names and fails closed when it finds none. It has only ever talked to a fake server. **Run it against an Idswyft sandbox and tighten `src/providers/idv/idswyft.ts` to what it actually returns.** Until then expect real documents to land in manual review more often than they should, which is the safe direction.
- **Twilio Verify and any carrier gateway**: tested with mocked HTTP only. Confirm delivery to Trinidad and Tobago numbers on the networks your users are on.
- **Docker images**: no Docker daemon was available here, so `Dockerfile` and `docker-compose.yml` were never built. The same install-and-boot steps they perform were verified by hand (see above).
- **S3 evidence store**: not exercised at all. It is a small adapter around the AWS SDK.

More in [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md), including things that are deliberately not built (admin MFA, key rotation, face-based duplicate detection).

## Documentation

- [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md): an exact, timed, step-by-step script for demoing the whole product (about 8 minutes)
- [docs/STATUS_AND_NEXT_STEPS.md](docs/STATUS_AND_NEXT_STEPS.md): what is here today and the ordered readiness plan
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): modules, data model, trust boundaries and the reasoning behind them
- [docs/API.md](docs/API.md): every endpoint, request, response and error code
- [docs/PHASE2_SEAMS.md](docs/PHASE2_SEAMS.md): what Phase 2 can build on, and what Phase 1 deliberately leaves out
- [docs/PRODUCTION_READINESS.md](docs/PRODUCTION_READINESS.md): the honest list of what to do before real users


## Showing the citizen app and staff console on GitHub Pages

GitHub Pages only serves static files, so it cannot run the PRUUF server. `npm run build:pages` writes a static copy of the citizen app and the staff console to `docs/` (`docs/index.html`, `docs/admin/index.html`, `docs/assets/`). It is the same app code with `web/api-demo.js` and `web/admin-demo.js` standing in for the server, both reading one shared store (`web/demo-store.js`) in the browser's localStorage. Everything runs in the visitor's browser: no SMS is sent, photos never leave the page, passkeys are simulated, and the outcome comes from the scenario picked in the DEV panel. A failed attempt in the citizen app shows up in the staff console on the same browser, and a reviewer decision there changes what the citizen sees. The console starts with a few invented past attempts so it is not empty; its demo logins are on its sign-in page. On wide screens the citizen page also shows the verification pipeline, a live server-activity log and the internal record. The bank demo is not included; it needs the real server.

1. Run `npm run build:pages` and commit the `docs/` folder.
2. On GitHub: **Settings > Pages > Build and deployment > Deploy from a branch**, branch `main`, folder **`/docs`**, then Save.
3. The citizen app appears at `https://<your-user>.github.io/<repo>/` and the staff console at `https://<your-user>.github.io/<repo>/admin/` after a minute or two.

If the site still shows this README, Pages is set to the repo root: the build also writes a root `index.html` that forwards to `docs/`, so push that file too (or switch the folder to `/docs`). Check that `docs/index.html` is really in the repo on GitHub.

Run the build again after changing anything in `web/`.


## Consent and privacy notice

The citizen app opens with a short "Before you start" list (what we collect, why, how long we keep it, who sees it, your choices), a link to the full notice, and a consent box. A "Privacy notice" link stays at the bottom of every screen and opens the full notice without losing your place.

- Text lives in `web/notice.js`. It is a **template**; see `docs/PRIVACY_NOTICE_REVIEW.md` for every claim and the questions a lawyer must answer.
- The server records the notice version in the `consents` table. `GET /v1/notice` returns the version and the real photo-retention days, so the text always matches `EVIDENCE_RETENTION_DAYS`.
- A code request that names an older notice version is refused with 409 `NOTICE_VERSION_MISMATCH`.


## Appeals

When an attempt fails, the app offers "Ask a person to check". That opens an appeal: a trained member of staff sees the photos, the reasons and the person's note in the console's **Appeals** tab and either overturns the result (the document block is lifted and the person gets one free retry) or upholds it. The person sees the outcome in the app. Hard controls such as a duplicate document can only be overturned by an admin. The target answer time is `APPEAL_TARGET_HOURS` (default 48). The dashboard shows open appeals, overdue ones and the overturn rate. Details are in `docs/API.md`.


## Reaching everyone

- **Assisted checks.** Staff use the console's **Assisted checks** tab to make a single-use code and open the app on a branch device. The person types their own text code and agrees themselves; no passkey is made on the shared device. The result is the `assisted` level, recorded under the staff member's name, and that staff member cannot decide a review or appeal of it.
- **Weak connections and poor cameras.** Photos are compressed in the browser, checked for darkness, glare and blur before sending, and uploads retry until signal returns. A reload or dropped connection resumes the same check instead of counting as a new attempt.
- **Accessibility.** Every screen of the app and console passes an automated WCAG 2.1 AA scan (axe-core), works by keyboard alone, reflows at 320px wide, respects reduced motion and Windows high-contrast mode, and moves focus to each new screen's heading for screen readers. The selfie is a single photo with no head-turning. Run the scan yourself with `python3 scripts/a11y-check.py` against the Pages build (see the script's header).


## Staff account security, and the policy pages

The staff console now has server-side sign-out, an idle timeout, a cap on open sessions, sign-in limits per address and per email, a password policy, password change, administrator-issued reset codes (no emailed link), and an authenticator app (TOTP). Set `ADMIN_MFA_REQUIRED=true` to make it compulsory; production refuses to start without it. Responses carry a strict Content-Security-Policy and `no-store` on API answers. The server sets no cookies. Details and routes: `docs/API.md`, and the threat-by-threat list in `docs/SECURITY.md`.

Two test files attack the running app: `test/security-auth.test.ts` (tokens, sessions, roles, ownership, sign-in limits, reset, authenticator) and `test/security-input.test.ts` (hostile values in every public field, oversized and malformed bodies, fake image files, headers, cookies, CORS).

People verifying can open **Privacy notice** and **Rules of use** from the footer. The notice (`web/notice.js`, now `privacy-notice-2026-5`) names the outside companies and says there are no cookies. The rules (`web/rules.js`) hold the acceptable-use rules and the fees and refunds statement. Both are templates for a lawyer to review (`docs/PRIVACY_NOTICE_REVIEW.md`).


## Abuse defences and security alerts

Text-message pumping caps, per-address staff lockouts, evidence-viewing limits, assisted-check caps and duplicate-document alerts feed a **Security alerts** tab in the staff console. See `docs/SECURITY.md`.
