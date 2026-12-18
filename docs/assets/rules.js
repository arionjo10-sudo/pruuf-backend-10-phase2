// Rules of use for people verifying: acceptable use, and fees and refunds. Written once for the real app and the Pages demo.
// This is a working template, not legal advice: have a lawyer review it, and decide whether people must tick to accept it.

export const RULES_VERSION = 'rules-of-use-2026-1';
export const RULES_DATE = '12 December 2026';
export const SECURITY_CONTACT = 'security@pruuf.test';

export function ruleSections() {
  return [
    {
      id: 'use', title: 'Acceptable use',
      body: [
        'PRUUF Verify exists to confirm that you are you. To keep it trustworthy for everyone, please:',
        [
          'Use only your own genuine ID and your own face.',
          'Do not use someone else’s ID, an altered or fake document, a photo of a screen or a copy, or a recording or mask in place of a live face.',
          'Do not try to get around a check: no automated tools, emulators, or repeated attempts with different details.',
          'Do not probe, overload or attack the service, and do not try to reach anyone else’s information.',
          'Do not verify on behalf of another person. If you need help, ask a member of staff to help you in person.',
        ],
        'If we find a document or account being misused, we can block that document, stop the account, tell the organisation that asked you to verify, and tell the authorities where the law requires it. If you think we made a mistake, you can appeal in the app and a person will look again.',
        `Found a weakness? Please tell us at ${SECURITY_CONTACT} rather than using it. We will not treat honest, careful reports as an attack.`,
      ],
    },
    {
      id: 'staff', title: 'For staff and partners',
      body: [
        [
          'Open a person’s details or photos only when a case needs it. Every view is logged and checked.',
          'Never copy, photograph or forward ID photos, and never share your sign-in or authenticator.',
          'Do not decide a case for someone you helped in person.',
          'Organisations that use PRUUF Verify may use the result only for the purpose they told the person about.',
        ],
      ],
    },
    {
      id: 'fees', title: 'Fees and refunds',
      body: [
        [
          'Right now PRUUF Verify costs you nothing and takes no payment from you. There is nothing to refund.',
          'If the organisation that asked you to verify charges you for something else, such as opening an account, any refund is decided by that organisation, not by PRUUF Verify.',
          'If a result is wrong, appeals are free. If we hold your photos in error, you can delete them or ask us to.',
          'If this changes and we ever charge a fee, we will say so before you pay and set out the refund terms here first.',
        ],
      ],
    },
  ];
}
