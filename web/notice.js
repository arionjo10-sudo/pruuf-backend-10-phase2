// The privacy notice and consent text, written once for the real app and the GitHub Pages demo.
// NOTICE_VERSION must match src/services/phone.ts (a test checks this): the server records which version a
// person accepted. Change the text -> bump the version -> everyone is asked again.
// Every factual statement here is listed, with where the code enforces it, in docs/PRIVACY_NOTICE_REVIEW.md.
// This is a working template, not legal advice: have a lawyer review it before real people use it.

export const NOTICE_VERSION = 'privacy-notice-2026-5';
export const NOTICE_DATE = '12 December 2026';
export const CONTACT = 'privacy@pruuf.test';

/** The consent sentence next to the checkbox. Keep it to one idea: what we use, and for what. */
export const CONSENT_TEXT = 'I have read the privacy notice. I agree to PRUUF Verify using my phone number, ID photos and selfie, including a face comparison, to confirm who I am.';

/**
 * Sections for the summary rows (title + short) and the full notice (title + body).
 * body items: a string is a paragraph, an array is a bullet list.
 */
export function noticeSections({ retentionDays = 30, partner = null } = {}) {
  const who = partner ? partner.name : 'the organisation that asked you to verify';
  return [
    {
      id: 'collect', title: 'What we collect', short: 'Your phone number, ID photos, a selfie and a few device details.',
      body: [
        'To verify you, we collect:',
        [
          'Your mobile phone number, to send you a code and sign you in.',
          'A passkey for this device. We keep only its public key. Your fingerprint or face data never leaves your phone.',
          'Photos of your ID (front and back, or the photo page of a passport) and a live selfie.',
          'Details read from your ID: name, date of birth, document number and expiry date.',
          'A face comparison score between your selfie and the photo on your ID, and a liveness result.',
          'Device and network details such as device type, IP address and timing, which we use to spot fraud.',
          'A record of what happened during your check, and when.',
        ],
      ],
    },
    {
      id: 'why', title: 'Why we use it', short: 'To confirm it is really you, and to protect you and others from fraud.',
      body: [
        'We use your information to:',
        [
          'Confirm that the ID is real, that it is yours, and that a live person is present.',
          'Protect you and other people from fraud, such as someone using your ID or one person opening many accounts.',
          'Keep security and audit records of what staff and the system did.',
        ],
        'We do not sell your information and we do not use it for advertising or marketing.',
      ],
    },
    {
      id: 'face', title: 'Face comparison', short: 'Your selfie is compared with your ID photo. That is all it is used for.',
      body: [
        'Your selfie is compared with the photo on your ID to check that it is you and that you are a real person. The result is a score and a pass or fail. We use it only to decide this verification.',
        'Our ID-check provider receives your photos only to run this check and return a result to us.',
      ],
    },
    {
      id: 'keep', title: 'How long we keep it', short: `Photos are deleted within ${retentionDays} days of the decision.`,
      body: [
        [
          `Your ID photos and selfie are deleted automatically ${retentionDays} days after the decision at the latest. After you are verified you can delete them yourself at any time.`,
          'If a case needs a person to look at it, only trained staff see the photos, and every view is logged.',
          'Your verified record (your PRUUF ID, status, level and dates) is kept while you have an account.',
          'We keep a one-way code made from your document number. It cannot be turned back into the number. It lets us stop the same document being used twice, or being used again after it was declined.',
          'Security logs are kept so we can show what happened. They do not contain your photos.',
        ],
      ],
    },
    {
      id: 'who', title: 'Who can see it', short: `Only trained staff and our service providers. ${partner ? partner.name : 'Organisations'} learn only whether you are verified.`,
      body: [
        [
          'You can see your own status at any time.',
          'PRUUF staff can see your details and photos only when a case needs checking. Reviewers and admins have separate permissions, and their actions are logged.',
          'If a member of our staff helps you in person, they can see the screens and your photos as you go, and the check is recorded under their name. You still type your own code and agree yourself. They cannot be the one who decides a review or appeal of that check.',
          'Our service providers: the company that sends text messages and the company that checks IDs. They handle your information only to provide that service to us.',
          `${who[0].toUpperCase()}${who.slice(1)} learns only whether you are verified and at what level. It never sees your ID, photos or document number.`,
          'We share information with authorities only when the law requires it.',
        ],
      ],
    },
    {
      id: 'others', title: 'Other companies we use', short: 'A text-message company, an ID-check company, a hosting company, and Google for fonts.',
      body: [
        'These companies handle information for us. Each gets only what it needs to do its job.',
        [
          'Twilio sends the text message with your code. It receives your phone number and the message.',
          'Idswyft checks the ID and compares your face. It receives your ID photos and selfie for that check.',
          'A cloud hosting company stores our encrypted data and runs our service. It cannot read your photos or details.',
          'Google Fonts supplies the lettering on these pages. Your browser asks Google for the font files, so Google can see your IP address and browser type. Google does not receive anything you type or upload.',
          'Some of these companies are outside Trinidad and Tobago, so your information can be handled in other countries.',
          'We do not sell your information, and we do not use advertising or analytics companies.',
        ],
        'In the demo, nothing is sent to these companies.',
      ],
    },
    {
      id: 'storage', title: 'Cookies and browser storage', short: 'No cookies, no tracking. A sign-in key lives in this tab until you close it.',
      body: [
        [
          'We do not use cookies, and we do not use tracking or advertising tools.',
          'While you are signed in, your browser keeps a sign-in key in this tab (session storage). It is deleted when you sign out or close the tab.',
          'Your passkey stays on your device. We keep only its public key.',
        ],
      ],
    },
    {
      id: 'choices', title: 'Your choices', short: 'Ask a person to re-check a result, delete your photos, or stop at any time.',
      body: [
        [
          'You can stop at any point. Nothing is shared with anyone if you do not finish.',
          'If a check fails, you can ask a person to look at it again. A trained member of staff then sees your photos and what happened, and tells you the result in the app.',
          'After you are verified, use “Delete my stored images” to remove your photos now.',
          `You can ask for a copy of your information, ask us to correct it, or ask us to delete it, by writing to ${CONTACT}.`,
          'If you are not happy with how we handled your information, you can complain to the national data protection authority.',
        ],
      ],
    },
    {
      id: 'limits', title: 'What this is not', short: 'PRUUF Verify is not a government service.',
      body: [
        'PRUUF Verify does not check your ID against government records in this version. Being verified here does not replace any check that a bank or other organisation must do itself.',
      ],
    },
  ];
}

/** Plain-text summary used in the "Before you start" rows. */
export const summaryRows = (opts) => noticeSections(opts).filter((s) => ['collect', 'why', 'keep', 'who', 'others', 'storage', 'choices'].includes(s.id)).map(({ id, title, short }) => ({ id, title, short }));
