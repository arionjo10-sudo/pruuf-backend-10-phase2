# Privacy notice: review sheet

The notice text in `web/notice.js` is a **template**. It must be reviewed by a lawyer who knows Trinidad and Tobago data protection law before real people use it. This sheet lists every factual claim in it, where the code backs that claim up, and what a lawyer still needs to decide.

Current version: `privacy-notice-2026-5`. Change the text in `web/notice.js` and `NOTICE_VERSION` in `src/services/phone.ts` together. A test fails if they differ.

## Claims and where the code enforces them

| Claim in the notice | Where it is enforced |
|---|---|
| You must agree before we send a code | `requestOtp` in `src/services/phone.ts` rejects `consent: false` with `CONSENT_REQUIRED` |
| We record which notice version you agreed to, and when | `consents` table (phone hash, notice version, time) |
| A page showing an older notice is refused | `noticeVersion` mismatch returns 409 `NOTICE_VERSION_MISMATCH` |
| Photos are deleted within N days of the decision | `EVIDENCE_RETENTION_DAYS` (default 30) sets `delete_after` in `src/services/idv.ts`; the purge job deletes them. The app reads N from `GET /v1/notice` |
| You can delete your photos after you are verified | `POST /v1/me/evidence/delete`, button on the verified screen |
| Your phone number is stored as a hash, not in the clear | `phone_hash` columns |
| A partner only learns "verified" and the level | Partner endpoints return the state and level only |
| Not checked against a government source | `source_validated: false` on every record |
| Staff actions are logged | Hash-chained audit log |
| A staff member who helps in person sees your screens and photos, and cannot decide a review or appeal of that check | `assist_codes`, `idv_sessions.assisted_by`; `OWN_ASSISTED_CASE` in `resolveReview` and `resolveAppeal` |
| If a check fails you can ask a person to look again | `POST /v1/verification/appeal`; a staff member sees the photos, and the view is logged (`admin.viewed_appeal`) |

## Open questions for a lawyer

1. **Who is the data controller**, and what contact address goes in the notice? `privacy@pruuf.test` is a placeholder.
2. **Which T&T law applies** (Data Protection Act 2011, and which parts are in force) and which regulator the notice should name for complaints.
3. **Is face comparison "sensitive" data** under that law, and does it need stronger or separate consent?
4. **Retention periods:** is 30 days for photos right? How long may the verified record, audit log and consent record be kept?
5. **The ID vendor:** what do they keep, for how long, and in which country? The notice must say so once a real vendor is chosen. The mock vendor keeps nothing.
6. **SMS provider:** same questions for the phone number and message content.
7. **Under-18s:** whether they may use the service at all.
8. **Language:** whether a plain-language version is needed in other languages or formats.
9. **Withdrawing consent** and deleting the verified record: what the law requires, and whether the current "contact us" route is enough.
10. **Appeals:** is a 48 hour target (`APPEAL_TARGET_HOURS`) acceptable, and do reviewer notes about a person need to be shown to them on request?
11. **Assisted checks:** does consent given on a shared branch device, with staff present, meet the law's standard? Should the person get a printed or texted copy of the notice?
12. **Cross-border transfer** of data to vendors outside T&T.


## Added 12 December 2026 (version privacy-notice-2026-5)

- "Other companies we use": Twilio gets the phone number and message; Idswyft gets the ID photos and selfie; a hosting company stores encrypted data; Google Fonts sees the IP address and browser type. Check these names match the providers you actually switch on (`PHONE_PROVIDER`, `IDV_PROVIDER`) and that you have data-processing terms with each.
- "Some of these companies are outside Trinidad and Tobago": true for Twilio and likely for hosting. Ask your lawyer whether cross-border transfer needs wording or consent under the Data Protection Act.
- "Cookies and browser storage": true today (the server sets no cookie; a test checks). The session token sits in `sessionStorage`.
- Rules of use (`web/rules.js`): acceptable use, and fees and refunds ("costs you nothing"). Lawyer questions 13 and 14: does it need a tick box to bind people, and what refund terms apply once a partner pays or a citizen is charged.
