# Phase 1 demo script (about 8 minutes)

The story: **a person opens a bank account, and the bank uses PRUUF Verify to confirm who they are.** The bank is Coralwind Bank, which is fictional. Everything below runs on your laptop with no accounts or keys.

## Before the demo (2 minutes, do this once)

```bash
cd pruuf-backend
npm install                      # first time only
cp .env.example .env             # first time only
sed -i.bak "s|^MASTER_KEY=.*|MASTER_KEY=$(openssl rand -base64 32)|" .env   # first time only
npm run dev
```

Wait for the line saying the server is listening on port 8080. Then open **three browser tabs** in Chrome:

| Tab | Address | Used for |
|---|---|---|
| 1 | http://localhost:8080/bank | The bank, and the citizen's whole journey |
| 2 | http://localhost:8080/admin | The staff console |
| 3 | (spare) | Act 3's "clear no" journey, so tab 1 can keep the approved page |

**Passkey prompt.** Step 6 asks your computer for a fingerprint, face or PIN, which is real and impressive. If you would rather not risk it on stage, set up Chrome's pretend authenticator first: DevTools (F12) > three-dot menu > More tools > **WebAuthn** > tick **Enable virtual authenticator environment** > **Add authenticator** with protocol `ctap2`, transport `internal`, and all four boxes ticked. Leave DevTools open. The prompt then passes silently.

**To reset between runs:** press Ctrl+C in the terminal and run `npm run dev` again. Everything is in memory, so it starts empty.

---

## Act 1: the happy path (about 4 minutes)

Say first: *"Banks need to know who is opening an account, but they shouldn't each have to collect and store everyone's ID. PRUUF does the check once and tells the bank yes or no."*

| # | Do this (tab 1) | You will see | Say |
|---|---|---|---|
| 1 | Open `/bank`. Click **Open a checking account →** | Coralwind home page, then account choice | "This is an ordinary bank sign-up." |
| 2 | Leave **Everyday Checking** selected. Tick the agreement box. Click **Verify my identity with PRUUF →** | Browser moves to the PRUUF screen headed "Coralwind Bank asked you to verify your identity" | "The bank hands the person over. Note it says the bank only learns whether they're verified, not their ID." |
| 3 | Tick the consent box. Click **Get started** | Phone number screen | "Consent comes first, and it's recorded." |
| 4 | Type **555 0142**. Click **Send code** | Code screen with six boxes and a 30 second resend timer | "A text message goes to the phone." |
| 5 | *Optional:* type **000000** | Boxes shake, "That code isn't right. 2 tries left." | "Three wrong tries locks it. That blocks guessing." |
| 6 | After about 2 seconds a notification drops from the top. **Tap it** | Code fills in by itself and the screen moves on | "A real phone would get this by SMS. In development this banner stands in for the phone." |
| 7 | Click **Create passkey**. Approve the prompt (or it passes silently if you set up the pretend authenticator) | Screen moves to "Choose your ID" | "This ties the check to this device. There's no password to steal or reuse." |
| 8 | Click the grey **DEV** pill at the top and confirm the dropdown says **pass**. Click DEV again to close it | Dropdown shows the mock result | "Dev tool: it picks what the pretend ID checker will say, so the demo is repeatable." (Skip this talk track if you want it to look seamless. The default is already `pass`.) |
| 9 | Leave **National ID card** selected. Click **Continue** | "Front of your ID" | "Three document types are supported." |
| 10 | Click **Use a sample picture (dev)**, then **Use this photo** | Same screen for the back | "On a phone this opens the camera. Here we use a placeholder so no real ID is needed." |
| 11 | Repeat for the **back**, then the **selfie** | Spinner: "Checking your details" with changing messages | "It reads the ID, checks it hasn't expired, and compares the selfie to the ID photo." |
| 12 | Wait about 5 seconds | **You're verified.** Shows a PRUUF ID, assurance level "Enhanced (device-bound)", verified date, valid-until date | "The person gets a reference number, not a document. The assurance level records how strongly the device is tied to them." |
| 13 | Click **Continue to Coralwind Bank →** | "Reviewing your application…" for 2 or 3 seconds | "Now the bank asks PRUUF: is this person verified?" |
| 14 | | **You've been approved for Everyday Checking**, a card, TT$0.00, an account number ending in four digits | "Approved. The bank never saw a name, an ID photo or a phone number." |

If your passkey prompt says the device is *Standard (synced)* instead of *Enhanced*, that is correct for passkeys that sync through iCloud or Google. It is a good talking point: "the system knows which kind it is."

---

## Act 2: a person has to look at it (about 2 minutes)

Say: *"Not every case is clear. Some should go to a human, and the system never guesses."*

| # | Do this | You will see | Say |
|---|---|---|---|
| 1 | Tab 1: go to `/bank` again. Repeat Act 1 steps 1 to 4 but use a **new number, 555 0143** | Code screen | "Same journey, different person." |
| 2 | Tap the notification, create the passkey (if asked, repeat the approval) | "Choose your ID" | |
| 3 | Click **DEV**, choose **face_mismatch**, click DEV to close. Continue through the front, back and selfie as before | Spinner, then **A person is checking** | "The selfie only partly matched, so it didn't fail the person and it didn't pass them. It asks a human." |
| 4 | Click **Continue to Coralwind Bank →** | **Your application is on hold** | "The bank sees 'pending', nothing more." |
| 5 | **Tab 2** (`/admin`): click **reviewer@pruuf.test** under Demo accounts, then **Sign in** | Overview with counts | "Staff sign-in. There are three roles with different powers." |
| 6 | Click **Review queue**, then click the one row | The case: identity read from the ID, a list of checks (one amber **INCONCLUSIVE** on `face_match`), three evidence photos | "The reviewer sees exactly why it was flagged. Opening this page is itself recorded." |
| 7 | At **Decision**, choose **Approve**. In the note type `Same person in the photos, approving.` Click **Record decision** | Green message: "The user is now VERIFIED" | "A decision needs a written reason, and the reviewer can't override hard failures like an expired ID." |
| 8 | Tab 1: click **Check again** | **You've been approved for Everyday Checking** | "The bank didn't have to do anything. It just asked again." |

---

## Act 3: a clear no, then control (about 2 minutes)

| # | Do this | You will see | Say |
|---|---|---|---|
| 1 | **Tab 3** (leave tab 1 showing the approved page): open `/bank` and run the journey once more with **555 0144**, setting DEV to **face_reject** | "We couldn't verify you", then on the bank **We can't open your account right now** | "The person gets a safe message, not the reason. We don't tell a fraudster which check caught them." |
| 2 | Tab 2: click **Sign out**, then sign in as **admin@pruuf.test** | Tabs now include **Users** and **Audit log** | "Admins can do more. Reviewers can't." |
| 3 | **Users**: type `868 555 0143`, click **Look up** | The user's PRUUF ID and the last four digits of the phone | "Even staff only see the end of the phone number." |
| 4 | Type the reason `Reported lost device, holding the account` and click **Suspend** | "Record is now SUSPENDED" | "Instant control. The person is also signed out everywhere." |
| 5 | Tab 1 (still showing the approved page for 555 0143): reload it | **We can't open your account right now** | "The bank sees the change immediately, because it asks every time." |
| 6 | Tab 2: click **Audit log** | A green tag: **chain intact · N entries checked**, and the full list of who did what | "Every step is logged in a chain. If anyone edited history, this tag would turn red." |

Close with: *"That is Phase 1: phone, device, ID and selfie, then a decision with a person in the loop, a record per user, and a clean yes/no that other systems can read. Phase 2 plugs into that record."*

---

## Short version (3 minutes)

Do Act 1 only, skipping step 5 and step 8, then jump to Act 3 step 6 to show the audit chain.

## If something goes wrong

| Problem | Fix |
|---|---|
| The notification banner never appears | Wait 3 seconds. If still nothing, check the terminal says `DEV_ENDPOINTS=true` was loaded, meaning your `.env` was copied from `.env.example` |
| "Too many requests" or "Wait before asking for another code" | Use a different phone number (`555 0145`, and so on) or restart the server |
| The passkey prompt is cancelled | Click **Create passkey** again |
| "This browser can't create passkeys here" | Use Chrome or Edge at `http://localhost:8080` exactly. Passkeys don't work on a plain IP address |
| Page shows system fonts | The fonts load from the internet. It works fine offline, it just looks plainer |
| The port is in use | Stop the other server, or set `PORT=8090` in `.env` and use that port in every address above |
| You want to start fresh | Ctrl+C, then `npm run dev` |

## What to say if asked

- **"Is the ID check real?"** It's a mock that returns a chosen result. The real provider plugs in at one place, and the sandbox test is the first readiness step.
- **"Is the text message real?"** In the demo a banner shows it. The sending side is built and switches to a real gateway by configuration.
- **"Is this KYC?"** No. A PRUUF verification confirms identity for this product. It is not a regulatory KYC check, and the approval screen says so.
- **"Is Coralwind a real bank?"** No. It is made up, labelled as fictional on every page, and no account or money exists.
