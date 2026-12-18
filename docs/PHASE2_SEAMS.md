# Phase 2 seams

A **simulation** of the issuer, wallet and verifier described here now exists for demos: see [PHASE2_DEMO.md](PHASE2_DEMO.md). It does not change anything below: the real backend still issues nothing.

Phase 1 stops at an internal verified-user record. This page lists what that record offers to whatever comes next, what each seam is for, and, just as important, what is **not** built and what will need to change.

## What Phase 2 can rely on today

| Seam | Where | What it gives a Phase 2 service |
|---|---|---|
| **Stable opaque user id** | `users.id`, `PRF-XXXX-XXXX-XXXX` | A subject identifier that never changes and reveals nothing. A credential issuer can use it (or a derived identifier) as its subject without ever holding a phone or document number |
| **Assurance record** | `verifications` | `assurance_level` (`standard` / `enhanced`), `decision_basis` (`automated` / `manual_review`), `policy_version`, `verified_at`, `expires_at`. Enough to decide "may I issue at this level?" |
| **Assurance API** | `GET /internal/v1/users/:id/assurance` | A yes/no `verified` computed against the clock, plus level, and a `scope: internal_verified_user_record` marker so downstream teams do not over-read it as KYC |
| **Domain events** | `domain_events`, `GET /internal/v1/events` | Ordered, resumable, no personal data. An issuer subscribes to `verification.verified` to issue and to `suspended` / `expired` to revoke |
| **Device binding facts** | `devices` | Credential id, binding strength and counter per device. This is the holder-binding evidence a wallet-based credential needs ("this credential belongs to the person holding this device") |
| **Provider adapter** | `providers/idv/types.ts` | `IdvProvider` is vendor-neutral. A second provider, or one that is stronger, is a new class, not a new core |
| **Policy engine** | `domain/policy.ts` | New evidence (for example a government-source match) is a new check with its own key, terminal/overridable flags and reason code, plus a policy-version bump. Every historical decision keeps the version it was made under |
| **Audit log + consent records** | `audit_log`, `consents` | Tamper-evident history of who did what, and the notice version each person accepted |

A sketch of how Phase 2 hangs off this without touching Phase 1 internals:

```
Phase 1 core ──events──▶ credential issuer ──▶ wallet
     ▲                        │
     └──assurance API (is this subject still verified, and how strongly?)
```

## What is deliberately not built

Credential issuance, any wallet, DIDs, blockchain, Privado ID, government source validation, AML or sanctions screening, and any sharing API for relying parties. None are stubbed with fake behaviour. A verified user here means "this person controls this phone and this device, and an ID document passed our checks", **not** regulatory KYC.

## What will need to change when Phase 2 starts

Being honest about these now is cheaper than discovering them later.

1. **Events are pull-only.** Consumers poll a cursor. A real issuer will want push (signed webhooks to subscribed services) or a broker. The outbox table already holds everything needed; add a relay.
2. **Service keys are all-or-nothing.** Any key in `SERVICE_API_KEYS` can read any user and every event. Per-service scopes (for example "assurance read only", "events read only") are needed before more than one internal consumer exists.
3. **Assurance levels are our own two labels.** `standard` and `enhanced` describe device binding strength, not a formal scale. If a credential or a regulator will reference levels, agree and map them explicitly, and record the mapping in the policy version.
4. **Evidence is deleted after 30 days.** That suits data minimisation, but a Phase 2 re-check, a dispute or a regulator may need more. Decide a retention rule per purpose before building on the assumption either way.
5. **Duplicate detection is by document number only.** Phase 2 identity binding will probably want face-based de-duplication, which needs a biometric comparison capability and a legal basis for it that Phase 1 avoided on purpose.
6. **Key rotation does not exist yet.** Ciphertexts carry a `v1.` prefix so a second scheme can coexist, but there is no re-encryption tooling. Issuing long-lived credentials makes this more urgent.
7. **Verified at one moment.** Nothing re-checks a document or phone after verification, apart from expiry. Re-verification triggers (SIM change, device loss, document renewal) are product decisions to make.

## Where each Phase 2 piece would plug in

- **Government source validation**: a `SourceValidator` interface called inside `finalizeIdv` before `decide`, producing a `source_validation` check. Its outcome is stored in `check_results` like any other.
- **AML screening**: a separate service, ideally triggered by `verification.verified`, writing its result back through a new internal endpoint rather than adding code to the core.
- **Credential issuer**: a separate deployable. Reads the assurance API, consumes events, holds its own keys, and never receives personal data from the core.
