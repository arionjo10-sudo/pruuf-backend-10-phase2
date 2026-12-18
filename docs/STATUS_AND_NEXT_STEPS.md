# PRUUF Verify, Phase 1: status and next steps

Snapshot date: 2026-12-09. Scope: software only. Phase 1 ends at an internal verified-user record. No credential issuance, wallet, blockchain, Privado ID, government-source validation or AML screening, and a verified user is not regulatory KYC.

## 1. What is in this folder

| Folder / file | What it is | State |
|---|---|---|
| `src/` | The backend: Node 22 + TypeScript + Fastify, PostgreSQL, Redis | Working, tested |
| `test/` | 206 automated tests | Passing |
| `web/` | **Working web client** served by the backend: citizen app at `/`, staff console at `/admin`. Real passkeys, photo upload, live status, review queue with evidence, suspend/reinstate, audit check | Working, tested in real Chrome. Reference quality (see below) |
| `web/bank.*` | **Coralwind Bank (fictional) demo**: a bank landing page, account choice, hand-off to PRUUF Verify, and an approved / on-hold / declined page with a pretend checking account | Working, tested in Chrome. Development only |
| `scripts/e2e-browser.py` | Drives the web client in a real browser, including a virtual passkey | Working |
| `scripts/demo.ts` | Runs a full journey against a live server (`npm run demo`) | Working |
| `demo-frontend/index.html` | Clickable stakeholder demo (polished, animated) | Simulation only. For showing the idea; the real client is `web/` |
| `docs/` | ARCHITECTURE, API, PHASE2_SEAMS, PRODUCTION_READINESS, this file | Current |
| `Dockerfile`, `docker-compose.yml`, `.env.example` | Packaging and configuration | Written, **Docker images never built** |
| `.vscode/` | Tasks (dev, test, typecheck, demo), debugger launch, recommended extensions | Ready |

### Capabilities that exist now
- Phone proof: 6-digit code, 3 tries, resend and hourly limits, lockout. Local OTP over any SMS gateway, or Twilio Verify.
- Device binding: real WebAuthn passkeys, hardware-bound vs cloud-synced recorded, replay and cloned-authenticator detection, step-up before adding a second device.
- ID verification: Idswyft adapter and a scenario-driven mock; encrypted evidence storage; signed webhook with replay protection; reconciliation job for lost webhooks.
- Decisions: policy engine `pruuf-policy-1.0` with 9 checks, fail-closed on missing data, hard controls no reviewer can override, versioned and recorded per decision.
- Lifecycle: PENDING, IN_PROGRESS, VERIFIED, UNDER_REVIEW, FAILED, EXPIRED, SUSPENDED, with full history and one current record per user.
- Operations API: review queue, approve/reject with written reason, suspend/reinstate, audited evidence viewing, funnel counts, tamper-evident audit log with a verify endpoint, three roles.
- Phase 2 seams: opaque user ID, assurance level, internal assurance API, ordered events feed, adapters, audit trail.
- Safety: PII encrypted at rest, keyed-hash lookups, rate limits, idempotency keys, production config guards that refuse unsafe combinations.

### What is NOT here
- **No native mobile app.** `web/` runs in a browser and was tested on desktop Chrome only. Not yet tried on real iPhones or Androids.
- **No liveness capture.** The selfie is an ordinary photo from the camera or file picker. A real provider's liveness SDK (which proves a live person, not a photo of a photo) still has to be added, and the selfie step must be replaced by it.
- **`web/` is a reference client, not the final design.** It has the right flow and error handling but plain styling next to the demo, English only, no accessibility audit, no analytics, no offline handling.
- **Staff console has no MFA/SSO** and no pagination or filtering on the queue.
- Credential issuance, wallet, Privado ID, blockchain, government-source validation, AML (deliberately Phase 2).
- Staff MFA/SSO, key rotation, push webhooks to other services, face-based duplicate detection.

## 2. How much has been verified

| Verified by running it | Not verified against the real thing |
|---|---|
| Full test suite on in-process PostgreSQL and on real PostgreSQL 16 | **Idswyft**: adapter built from their docs; only tested against a fake server |
| Redis store on a real `redis-server` | **Twilio Verify** and any carrier gateway: mocked HTTP only; no delivery test to Trinidad and Tobago numbers |
| Five replicas migrating one database at once | **Docker images**: no daemon was available; compose file only syntax-checked |
| Built server from a production-only install, driven by `curl` | **S3 evidence store**: not exercised |
| Fresh unzip, install, typecheck and tests | Load, security review, real-device passkey flows on iOS and Android |
| Web client in real Chrome with a virtual passkey: verified, rejected and review journeys; reviewer approves with evidence images; admin suspends; audit chain intact | The web client on real phones, with a real camera, over HTTPS, in Safari and Firefox |

## 3. Open on your machine in VS Code

```bash
unzip pruuf-verify-phase1-backend.zip && cd pruuf-backend
code .                         # accept the recommended extensions
npm install
cp .env.example .env
sed -i.bak "s|^MASTER_KEY=.*|MASTER_KEY=$(openssl rand -base64 32)|" .env
npm run dev                    # or F5 "Debug API server"
```
Then open **http://localhost:8080/bank** for the full story (a fictional bank account opening that uses PRUUF), **http://localhost:8080** (citizen app on its own) and **http://localhost:8080/admin** (staff console; demo logins are listed on the sign-in screen). A small DEV pill at the top of the citizen app picks the mock ID outcome. Run Tasks (Terminal > Run Task) for tests, typecheck, the API demo journey and the browser test. Open `demo-frontend/index.html` with Live Server to see the stakeholder demo.

## 4. Next steps for readiness

### A. This week: make the unknowns known
1. **Idswyft sandbox run.** Get a sandbox key, run a good, a bad and an expired document, and record the real response and webhook shapes. Tighten `src/providers/idv/idswyft.ts` and its tests to match. Confirm their data-handling terms. *Biggest single risk.*
2. **Build and run the Docker image** on a machine with Docker; fix anything it reveals.
3. **Choose the SMS route** (Twilio Verify or a local carrier gateway), send test codes to real Trinidad and Tobago numbers on the main networks, and measure delivery time and cost.

### B. Before any pilot
4. **Take the client to production quality.** The flow already works in `web/`. Remaining: integrate the ID provider's liveness SDK in place of the plain selfie, test on real iOS and Android browsers over HTTPS (or wrap as a native app / PWA), apply the polish and motion from the stakeholder demo, add languages and an accessibility pass.
5. **Add MFA or SSO to the staff console** (it works today with passwords only), plus queue filtering and paging. Reviewers see identity documents.
6. **Decide policy with advice:** privacy notice text, evidence retention (default 30 days), verification lifetime (default 730 days), who may see what. These are product and legal decisions; the code only enforces what you set.
7. **Real hosting:** TLS, a domain for `RP_ID`, managed PostgreSQL with backups, Redis with a password, `MASTER_KEY` in a secret manager, `TRUST_PROXY=true`.
8. **Monitoring and alerts** on OTP failure ratio, rejected webhooks, device counter regressions, job failures, review-queue age.
9. **Tune thresholds** (`FACE_MATCH_THRESHOLD`, `FACE_REJECT_BELOW`, attempt and OTP limits) against real provider results on your population.

### C. Before public launch
10. Load test, and an independent security review or penetration test.
11. Anchor the audit-chain head hash outside the database on a schedule.
12. Key rotation tooling; per-service API scopes for `/internal/v1`.
13. Test passkeys on real iOS and Android devices, including the "synced vs device-bound" classification you will actually see.
14. Support runbook: SIM swap, lost phone, reviewer escalation, user data-deletion requests (the delete-evidence endpoint exists).
15. Decide the first-device binding risk: someone controlling a number before the real user binds a device could bind their own. Consider requiring binding during the document step or adding an out-of-band check.

### D. Preparing for Phase 2 (not now)
16. Push delivery of events (signed webhooks) instead of polling.
17. Agree an assurance scale if anyone external will reference levels.
18. Plan where government-source validation and AML plug in (`docs/PHASE2_SEAMS.md`).

## 5. Suggested order
A1 (Idswyft) and A3 (SMS) first, since their answers can change the client and policy work. Then B4 and B5 in parallel, then B6 to B9, then pilot with a small, supervised group before section C.

Details on every item: `docs/PRODUCTION_READINESS.md`.
