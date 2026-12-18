# Security checklist: what is covered, where, and what is not

Written 12 December 2026. "Test" names the file that fails if the protection is removed.

## Policies and notices

| Item | Status | Where |
|---|---|---|
| Cookie consent | **Not needed: no cookies are set.** A sign-in key is kept in this tab's session storage and removed on sign out or tab close. The notice says so. If you ever add analytics, ads or a login cookie, add a consent banner first. | `web/notice.js` (Cookies and browser storage); test: "never sets a cookie" |
| Third-party disclosure | **Done.** Twilio, Idswyft, hosting, Google Fonts, and "some are outside Trinidad and Tobago". Self-hosting the fonts would remove Google from the list. | `web/notice.js` (Other companies we use) |
| Acceptable use policy | **Done as a template.** Informational for citizens; staff and partner rules included. Binding acceptance (a tick box) is a decision for your lawyer. | `web/rules.js` |
| Refund policy | **Not applicable today: nothing is charged.** The page says so and promises terms before any fee. Needs real terms the day you charge. | `web/rules.js` |
| Privacy notice | Done, versioned; a changed notice asks everyone again. | `web/notice.js`, `test/notice.test.ts` |

## Broken authentication

| Attack | Protection | Test |
|---|---|---|
| Guessing staff passwords | scrypt hashes, constant-time compare, same answer and timing for unknown emails, account lock after 5 (15 min), limits per address and per email | security-auth |
| Using one address to try many accounts | per-address limit | security-auth |
| Stolen token still works after sign out | sign-out revokes on the server | security-auth |
| Abandoned session | 30 idle minutes, 8 hours at most, 3 open sessions | security-auth |
| Disabled person keeps access | disabling ends sessions at once | security-auth |
| Stolen password alone | authenticator app (TOTP), compulsory in production; replay of a used code refused; secret encrypted at rest | security-auth |
| Token in URL or cookie | only the Authorization header is read | security-auth |
| Database leak hands out sessions | only token hashes are stored | security-auth |
| Citizen token on staff routes and the reverse | separate token tables | security-auth |
| Reading another person's check | ownership checks | security-auth |
| Guessing text-message codes | 3 tries, then locked; a code works once | security-auth, otp |
| Role escalation | role checked on every staff route | security-auth, admin |

## Password reset

No public "forgot password": a mailed link can be intercepted, poisoned through the Host header, or used to find which emails are staff. Instead an administrator issues a one-time code (12 characters, 30 minutes, hashed, one live code per person). Using it checks the password policy, signs the person out everywhere and clears the lock. Every failure answers identically; guesses are limited per address and per email. An administrator cannot reset their own account. Citizens have no passwords (text code plus device passkey). Tests: security-auth, "password reset".

## Input validation

Every body and parameter is checked with a schema (zod); ids must be UUIDs; bodies over 128 KB are refused before reading; photos must really be JPEG, PNG or WebP (checked by their bytes, not their name) and 8 MB at most; queries are parameterised, so injection strings are stored or refused, never run. Errors never include stack traces or file paths. Test: security-input.

## Headers and browser

Content-Security-Policy (scripts only from this server, no framing, no inline scripts), no-referrer, Permissions-Policy, nosniff, HSTS, no-store on API answers, CORS limited to your origins. Test: security-input.

## Not covered, or needs a decision

- **Self-hosted fonts.** The pages load fonts from Google (disclosed). Self-hosting removes that third party and lets the policy drop `fonts.googleapis.com`.
- **Staff recovery codes for the authenticator.** Today another administrator resets a lost phone. With one administrator, use the command line (`npm run admin:create`) on the server.
- **Citizen SIM-swap.** A person who loses their number can pass the text step; the device passkey is what protects returning users. Strong re-verification after a number change is a Phase 2 decision.
- **Dependency scanning, penetration test, WAF, DDoS protection, secrets manager, backups.** Not software in this repo; plan them before launch.
- **Real-device checks.** Not tried with real SMS, a real authenticator app on a phone (the codes were computed by the test), Safari, Firefox, or a real screen reader.

## Abuse defences and the security alerts feed

| Threat | Defence | Settings |
|---|---|---|
| Text-message pumping (codes sent to numbers an attacker profits from) | Hourly cap per number block (all but the last 3 digits) and per network (IPv4 /24, IPv6 /48); daily budget with a warning at 80% and a stop at 100% | `OTP_PREFIX_PER_HOUR`, `OTP_SUBNET_PER_HOUR`, `SMS_DAILY_BUDGET` |
| Locking staff out by guessing their password | Failures counted per account **and** address: 5 bad tries lock that address only (15 min). If many addresses guess one account, it closes to addresses it has not seen before; known addresses still work. A password reset or change clears locks | `ADMIN_ACCOUNT_FAILS_PER_HOUR` |
| Staff browsing ID photos | Per-person hourly cap, alert when one person opens photos of many different people | `EVIDENCE_VIEWS_PER_HOUR`, `EVIDENCE_ALERT_PEOPLE_PER_HOUR` |
| Staff making many assisted-check codes | Daily cap per person and an alert | `ASSIST_CODES_PER_DAY` |
| Stolen ID used first, real owner turned away later | Alert when a document already held by another account is submitted (no personal data in it: a fingerprint prefix and two account ids) | none |

Alerts (`security_alerts`) are de-duplicated: a repeat within an hour raises the count on the open alert. Administrators and auditors can read them, only administrators close them, and closing needs a note. They also show on the dashboard and as a badge on the Security alerts tab. Alerts never contain phone numbers or document numbers.

A duplicate document no longer ends in a refusal. The applicant goes to **manual review** with a neutral message (visit a branch or contact support, bring your ID), and only an **administrator** can decide. The case shows both accounts side by side (name, date of birth, phone ending, account age, status, face score). Approving needs a tick for "checked the original document and the person's face in person" and a note of at least 20 characters, and suspends the account that held the document first. Rejecting blocks the document for the applicant and leaves the first account alone. Reviewers cannot decide these cases (`ADMIN_ONLY`).
