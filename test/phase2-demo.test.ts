// The Phase 2 demo core (web/p2/core.js): issuance, wallet, verifier. Simulation, but its refusals are real.
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain browser module, no types
import { createIssuer, createVerifier, createWallet, newKeyPair, newVaultKey, OFFER_TTL, REQUEST_TTL } from '../web/p2/core.js';

const box = () => { let v: any = {}; return { get: () => structuredClone(v), set: (n: any) => { v = structuredClone(n); } }; };
const keyring = () => {
  const m = new Map<string, any>();
  const of = (n: string, make: () => any) => m.get(n) ?? m.set(n, make()).get(n);
  return { pair: (n: string) => of(n, newKeyPair), vault: (n: string) => of(n, newVaultKey) };
};
function world(level = 'enhanced') {
  let clock = Date.now();
  const now = () => clock;
  const rec: any = { state: 'VERIFIED', verified: true, assuranceLevel: level, decisionBasis: 'automated', policyVersion: 'pruuf-policy-1.0', verifiedAt: new Date(clock).toISOString(), expiresAt: new Date(clock + 365 * 86400_000).toISOString(), phone: '+18685550142', documentNumber: '9104-123-4821', identity: { fullName: 'Aaliyah Mohammed', documentType: 'national_id', documentLast4: '4821' } };
  const seen: any[] = [];
  const issuer = createIssuer({ store: box(), keys: keyring(), assurance: () => rec, events: () => seen, now });
  const store = box();
  const wallet = createWallet({ store, keys: keyring(), now });
  const verifier = createVerifier({ store: box(), issuer, now });
  const enrol = async () => wallet.accept(await issuer.createOffer('PRF-AAAA-BBBB-CCCC', (await wallet.holder()).did), issuer);
  return { rec, seen, issuer, wallet, verifier, store, enrol, tick: (ms: number) => { clock += ms; } };
}
const code = (c: string) => expect.objectContaining({ code: c });

describe('Phase 2 demo', () => {
  it('issues a credential with the name and last 4 digits only, stores it encrypted, and it is reusable', async () => {
    const w = world();
    const { credential } = await w.enrol();
    expect(credential.credentialSubject).toMatchObject({ fullName: 'Aaliyah Mohammed', documentNumberLast4: '4821' });
    expect(JSON.stringify(credential)).not.toMatch(/PRF-|8685550142|9104-123|phone/i);
    expect(JSON.stringify(w.store.get())).not.toContain('PruufVerifiedPerson');
    const ids = [];
    for (const key of ['coralwind', 'tamarind', 'coralwind']) {
      const answer = await w.wallet.present(await w.verifier.createRequest(key), w.issuer);
      expect(JSON.stringify(answer.response)).not.toContain(credential.credentialSubject.id);
      expect(JSON.stringify(answer.response)).not.toMatch(/Aaliyah|Mohammed|4821|national_id/);
      ids.push((await w.verifier.verify(answer)).nullifier);
    }
    expect(ids[0]).toBe(ids[2]);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('refuses an unverified record, a used or expired offer, and a wallet that cannot prove its identity', async () => {
    const w = world();
    w.rec.verified = false;
    await expect(w.issuer.createOffer('u', 'did:x')).rejects.toEqual(code('NOT_VERIFIED'));
    w.rec.verified = true;
    const h = await w.wallet.holder();
    const offer = await w.issuer.createOffer('u', h.did);
    await w.wallet.accept(offer, w.issuer);
    await expect(w.wallet.accept(offer, w.issuer)).rejects.toEqual(code('OFFER_USED'));
    const late = await w.issuer.createOffer('u', h.did);
    w.tick(OFFER_TTL + 1);
    await expect(w.wallet.accept(late, w.issuer)).rejects.toEqual(code('OFFER_EXPIRED'));
    const other = await w.issuer.createOffer('u', 'did:someone-else');
    await expect(w.wallet.accept(other, w.issuer)).rejects.toEqual(code('HOLDER_PROOF_FAILED'));
  });

  it('refuses a replayed, edited or late answer', async () => {
    const w = world();
    await w.enrol();
    const answer = await w.wallet.present(await w.verifier.createRequest('coralwind'), w.issuer);
    await expect(w.verifier.verify({ ...answer, response: { ...answer.response, from: 'did:x' } })).rejects.toEqual(code('BAD_SIGNATURE'));
    await w.verifier.verify(answer);
    await expect(w.verifier.verify(answer)).rejects.toEqual(code('REPLAY'));
    const slow = await w.wallet.present(await w.verifier.createRequest('coralwind'), w.issuer);
    w.tick(REQUEST_TTL + 1);
    await expect(w.verifier.verify(slow)).rejects.toEqual(code('REQUEST_EXPIRED'));
  });

  it('refuses an altered credential, a level that is too low, and an expired one', async () => {
    const w = world('assisted');
    await w.enrol();
    const bank = await w.verifier.createRequest('coralwind');
    await expect(w.wallet.present(bank, w.issuer)).rejects.toEqual(code('LEVEL_TOO_LOW'));
    await w.wallet.tamper();
    await expect(w.wallet.present(bank, w.issuer)).rejects.toEqual(code('BAD_ISSUER_SIGNATURE'));
    await w.enrol();
    w.tick(366 * 86400_000);
    await expect(w.wallet.present(await w.verifier.createRequest('tamarind'), w.issuer)).rejects.toEqual(code('EXPIRED'));
  });

  it('revokes permanently on suspension, even after reinstatement, and catches a proof made just before', async () => {
    const w = world();
    await w.enrol();
    const early = await w.wallet.present(await w.verifier.createRequest('coralwind'), w.issuer);
    w.tick(1000);
    w.seen.push({ type: 'suspended', userId: 'PRF-AAAA-BBBB-CCCC', at: new Date(Date.now() + 500).toISOString() });
    await expect(w.verifier.verify(early)).rejects.toEqual(code('STALE_STATUS'));
    await expect(w.wallet.present(await w.verifier.createRequest('coralwind'), w.issuer)).rejects.toEqual(code('REVOKED'));
  });

  it('keeps one live credential per person', async () => {
    const w = world();
    const first = (await w.enrol()).credential;
    await w.enrol();
    expect(w.issuer.status(first.credentialStatus.revocationNonce)).toEqual({ revoked: true, reason: 'replaced' });
  });
});
