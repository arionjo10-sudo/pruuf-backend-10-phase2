# PRUUF Verify Phase 2 demo: a reusable credential in a wallet

**This is a simulation that runs entirely in the browser.** It shows what Phase 2 would feel like, using the
shapes of Privado ID's protocol (iden3comm). It does not use the Privado ID SDK, touches no blockchain and makes
no real zero-knowledge proof. Say so when you present it.

Note: the team behind Privado ID now operates under the **Billions** name
([announcement](https://billions.network/blog/privado-id-introduces-billions-the-first-global-human-ai-network)).
Confirm which product and terms you would actually build on before promising "Privado ID" to anyone.

## Run it

    npm run build:pages
    python3 -m http.server 8080 -d docs

**The demo phone:** open http://localhost:8080/phone/. It is a pretend phone with a lock screen, everyday apps, Messages (where the PRUUF code arrives; tap the notification to fill it in), PRUUF, Wallet, Coralwind and Tamarind. On a real phone the same page fills the screen. It looks like a modern phone but copies no maker's icons or logos, and it shows Privado ID as text only, not their logo. Keep the staff console open in another tab for the suspension step.

Or open http://localhost:8080 for the app on its own. It must be `localhost` or `https://` (browser cryptography is off elsewhere), so to
try it on a phone, publish `docs/` to GitHub Pages or another HTTPS host. The wallet lives in the browser you use:
verify and keep the wallet on the same device. On a phone, "Add to Home Screen" on the wallet page gives it an icon.

## Demo script (about 4 minutes, after the Phase 1 journey)

| Step | Do | Point to make |
|---|---|---|
| 0 | On the demo phone, tap the lock screen, then PRUUF | It feels like a real phone, with real-looking apps around it |
| 1 | Finish a verification with the `pass` outcome, then **Add to my PRUUF Wallet** | Only a verified person can get a credential |
| 2 | Read the offer, tick the box, **Unlock and add it** | No name, phone, birth date, ID number or photo goes into it |
| 3 | **Use it at a service** > Coralwind Bank > share | The bank gets yes or no; no ID upload |
| 4 | **Try another service** > Tamarind Mobile | One verification, reused; each service gets a different ID |
| 5 | Choose Coralwind again, then **Decline** | The person decides every time |
| 6 | On a verified result, **Replay the answer** | A copied answer is refused |
| 7 | Wallet > Try to break it > **Alter my credential**, then use it | A changed credential is useless |
| 8 | Delete it, add a new one, suspend the person in the staff console (User lookup), use it again | PRUUF can withdraw it |

Open "Behind the scenes" on either page to show the messages: offer, fetch request, credential, request, proof.

## The phone: Wallet and Messages

- **Wallet cards** work like a phone wallet. Tap a card to bring it forward and see its details, tap the front card again to flip it. The PRUUF ID flips to a sample code. The bus pass has "Tap to board" and the café card has "Add a stamp". Both are invented and exist only to make the wallet feel lived in.
- **The Wallet stays current.** It watches the rest of the demo, so verifying in PRUUF, a staff suspension or a reset shows up without reopening it. After you are verified, tapping the "You're verified" notification or "Add to my PRUUF Wallet" opens the Add to Wallet sheet directly. Before that, the wallet's **Verify with PRUUF** button takes you to the PRUUF app.
- **Notifications** drop from the top with a two-note ping, a buzz and the island swelling. The ping uses the Web Audio API, so it starts after the first tap on the phone. Turn it off in Settings or with the checkbox beside the phone. Settings also has **Send a test notification**.
- **Messages** has a thread list with search and unread dots, conversations with bubbles, receipts and a typing indicator, a new-message screen, and replies from the pretend contacts. The **PRUUF** thread shows the real codes the demo "sent". Sender threads such as PRUUF and the bank cannot be replied to, as on a real phone.
- If the wallet does not know who you are (for example the phone was opened in a new tab after verifying), it falls back to the last person seen, then to the newest verified person. The demo has one person at a time.

## Guidelines for Phase 2

The first two are yours. The rest are proposed additions: keep, change or drop them.

1. A verified person gets a reusable credential from PRUUF.
2. The credential sits in a demo wallet on their phone or browser.
3. Only a current `VERIFIED` record can receive one, checked again at the moment of signing.
4. The credential holds the name, the document type and the **last 4 digits** of the document number, so the card shows whose it is; plus level, how it was decided, when, expiry and policy version. Never the full number, PRUUF ID, phone, birth date or photos. Services never see the credential, only the answer to their question.
5. Nothing is issued or shared without the person's action and an unlock.
6. A service learns the answer to its question, not the credential, and gets its own ID for the person.
7. It expires no later than the Phase 1 record. Suspension revokes it permanently; reinstating means a new one.
8. One live credential per person. A new one replaces the old.
9. A lost wallet is recovered by verifying again, not by copying keys.
10. The issuer is separate from the Phase 1 core and reads only assurance and events.
11. Every screen and every claim to stakeholders says "simulated". A credential is not regulatory KYC.

## What is real here and what is pretend

| Real in the demo | Pretend |
|---|---|
| ECDSA signatures, checked by wallet and verifier | DIDs (look like iden3, registered nowhere) |
| Wallet keys that cannot be exported; credential encrypted at rest | The unlock tap (no real passkey check) |
| Single-use offers and requests, expiry, replay refusal | The zero-knowledge proof: the wallet evaluates and signs the answer |
| Refusal after alteration or withdrawal | The revocation list and its root (no chain); the two services |

Because the proof is pretend, this verifier trusts the wallet to have checked PRUUF's signature. A real verifier
must not: that is what the Privado ID circuits are for. Everything sits in one browser's storage, so anyone using
that browser can edit it. Never put real identities in it.

## Code

`web/p2/core.js` (issuer, wallet, verifier; no browser dependencies), `env.js` (storage, keys, the read-only view of
Phase 1), `wallet.js` (Wallet app), `verify.js` (Coralwind and Tamarind), `phone.js` (the demo phone). Tests: `test/phase2-demo.test.ts`. The only change to Phase 1 screens is one
button on the verified result, shown in the static demo alone.

The Phase 1 pipeline panel and privacy notice still describe Phase 1 only ("no credential is issued"). The notice
would need a new version, reviewed by a lawyer, before any real issuance.

## To make it real (not in this demo)

Run the Privado ID issuer node and publish a schema; use their wallet or SDK; verify proofs with their verifier
library; decide where issuer keys live and how they rotate; per-service API scopes; pushed events so revocation
is immediate; and a legal basis and updated privacy notice.
