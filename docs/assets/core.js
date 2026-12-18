// PRUUF Phase 2 demo: a browser simulation of credential issuance, a holder wallet and a verifier, shaped like
// Privado ID / iden3comm. It is NOT the Privado ID SDK and it makes NO real zero-knowledge proof:
//   * DIDs look like iden3 DIDs but are not registered anywhere.
//   * Signatures are ECDSA P-256 (WebCrypto), standing in for Privado ID's BabyJubJub signature.
//   * The "proof" is evaluated by the wallet and signed by it. A real circuit would let the verifier check the
//     issuer's signature and non-revocation without trusting the wallet.
// Nothing here imports the browser: storage, keys and Phase 1 data are passed in, so it can be tested in Node.

export const ISSUER_NAME = 'PRUUF Verify (demo issuer)';
export const CREDENTIAL_TYPE = 'PruufVerifiedPerson';
export const SCHEMA_URL = 'https://example.invalid/pruuf/schemas/verified-person-v1.json';
export const CIRCUIT = 'credentialAtomicQueryV3-beta.1';
const COMM = 'https://iden3-communication.io/';
export const TYPES = {
  offer: `${COMM}credentials/1.0/offer`,
  fetch: `${COMM}credentials/1.0/fetch-request`,
  issuance: `${COMM}credentials/1.0/issuance-response`,
  request: `${COMM}authorization/1.0/request`,
  response: `${COMM}authorization/1.0/response`,
};
export const LEVEL = { assisted: 1, standard: 2, enhanced: 3 };
export const OFFER_TTL = 5 * 60_000;
export const REQUEST_TTL = 5 * 60_000;

/** Relying parties. Both are invented. `minLevel` is the only thing each one asks about the person. */
export const VERIFIERS = {
  coralwind: { name: 'Coralwind Bank', what: 'open an everyday checking account', minLevel: 2, color: '#0f766e' },
  tamarind: { name: 'Tamarind Mobile', what: 'register a new SIM', minLevel: 1, color: '#ea580c' },
};
export const verifierDid = (key) => `did:web:${key}.example.invalid`;

export class P2Error extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const no = (code, message) => { throw new P2Error(code, message); };

const subtle = () => globalThis.crypto?.subtle ?? no('INSECURE_CONTEXT', 'Open this demo on http://localhost or https://. Browser cryptography is switched off elsewhere.');
const enc = new TextEncoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
/** Stable JSON: keys sorted at every depth, so a signature does not depend on property order. */
export const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
  : JSON.stringify(v));
export const sha256 = async (text) => b64(await subtle().digest('SHA-256', enc.encode(text)));
const uuid = () => globalThis.crypto.randomUUID();
const randomNonce = () => globalThis.crypto.getRandomValues(new Uint32Array(1))[0];

const ALG = { name: 'ECDSA', namedCurve: 'P-256' };
const SIG = { name: 'ECDSA', hash: 'SHA-256' };
export const newKeyPair = () => subtle().generateKey(ALG, false, ['sign', 'verify']); // private key is not extractable
export const newVaultKey = () => subtle().generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
const publicJwk = (pair) => subtle().exportKey('jwk', pair.publicKey);
const sign = async (pair, obj) => b64(await subtle().sign(SIG, pair.privateKey, enc.encode(canonical(obj))));
export async function checkSignature(jwk, obj, signature) {
  try {
    const key = await subtle().importKey('jwk', jwk, ALG, true, ['verify']);
    return await subtle().verify(SIG, key, unb64(signature), enc.encode(canonical(obj)));
  } catch { return false; }
}
export async function didFor(jwk) {
  return `did:iden3:polygon:amoy:x${(await sha256(canonical({ x: jwk.x, y: jwk.y }))).replace(/[-_]/g, '').slice(0, 40)}`;
}
const message = (type, from, to, body, thid) => { const id = uuid(); return { id, typ: 'application/iden3comm-plain-json', type, thid: thid ?? id, from, to, body }; };

/**
 * The issuer. A separate service in a real build (docs/PHASE2_SEAMS.md): its own keys, its own records, and from
 * Phase 1 only the assurance answer and the events. It never receives a name, phone number, document or picture.
 *   store: { get(), set(value) }   keys: { pair(name) }
 *   assurance(userId) -> { verified, assuranceLevel, decisionBasis, policyVersion, verifiedAt, expiresAt }
 *   events() -> [{ type: 'suspended' | 'failed', userId, at }]
 */
export function createIssuer({ store, keys, assurance, events = () => [], now = () => Date.now() }) {
  const load = () => ({ offers: {}, issued: [], ...store.get() });
  const identity = async () => {
    const pair = await keys.pair('issuer');
    const jwk = await publicJwk(pair);
    const s = load();
    const did = await didFor(jwk);
    if (s.did !== did) store.set({ ...s, did, jwk }); // the public half: what a DID document would publish
    return { pair, jwk, did };
  };

  /** Consume Phase 1 events and the current assurance answer; revoke what no longer holds. Revocation is permanent. */
  function reconcile() {
    const s = load();
    const seen = events();
    let changed = false;
    for (const c of s.issued) {
      if (c.revokedAt) continue;
      const bad = seen.find((e) => e.userId === c.userId && Date.parse(e.at) >= Date.parse(c.issuedAt));
      const a = assurance(c.userId);
      const reason = bad ? bad.type : a.state === 'SUSPENDED' ? 'suspended' : a.state === 'FAILED' ? 'failed' : null;
      if (reason) { c.revokedAt = new Date(now()).toISOString(); c.revokeReason = reason; changed = true; }
    }
    if (changed) store.set(s);
    return s;
  }
  const revocationRoot = () => sha256(canonical(reconcile().issued.filter((c) => c.revokedAt).map((c) => c.revocationNonce).sort()));

  return {
    identity,
    reconcile,
    revocationRoot,
    async createOffer(userId, holderDid) {
      const a = assurance(userId);
      if (!a.verified) no('NOT_VERIFIED', 'Only a current, verified PRUUF record can receive a credential.');
      const { did } = await identity();
      const s = load();
      const offer = message(TYPES.offer, did, holderDid, { url: 'https://issuer.example.invalid/v1/agent', credentials: [{ id: uuid(), description: CREDENTIAL_TYPE }] });
      s.offers[offer.id] = { userId, holderDid, expiresAt: now() + OFFER_TTL, used: false };
      store.set(s);
      return offer;
    },
    /** The wallet answers the offer with a signed fetch request: that proves it holds the key behind its DID. */
    async issue({ request, signature, holderJwk }) {
      const s = load();
      const offer = s.offers[request.thid];
      if (!offer) no('UNKNOWN_OFFER', 'That offer does not exist.');
      if (offer.used) no('OFFER_USED', 'That offer was already used.');
      if (now() > offer.expiresAt) no('OFFER_EXPIRED', 'That offer expired. Ask for a new one.');
      if (request.from !== offer.holderDid || (await didFor(holderJwk)) !== offer.holderDid || !(await checkSignature(holderJwk, request, signature))) {
        no('HOLDER_PROOF_FAILED', 'The wallet could not prove it owns that identity.');
      }
      const a = assurance(offer.userId); // asked again: the person may have been suspended since the offer
      if (!a.verified) no('NOT_VERIFIED', 'This record is no longer verified.');
      const { pair, did } = await identity();
      const at = new Date(now()).toISOString();
      const revocationNonce = randomNonce();
      const unsigned = {
        '@context': ['https://www.w3.org/2018/credentials/v1'],
        id: `urn:uuid:${uuid()}`,
        type: ['VerifiableCredential', CREDENTIAL_TYPE],
        issuer: did,
        issuanceDate: at,
        expirationDate: a.expiresAt,
        // Name and the last 4 digits of the document, so the wallet card can show whose it is. Never the full
        // document number, the PRUUF ID, the phone number or the birth date. A service never receives these:
        // it gets only the answer to its question.
        credentialSubject: {
          id: offer.holderDid, type: CREDENTIAL_TYPE, assuranceLevel: LEVEL[a.assuranceLevel], decisionBasis: a.decisionBasis, verifiedAt: a.verifiedAt, policyVersion: a.policyVersion,
          fullName: a.identity?.fullName ?? null, documentType: a.identity?.documentType ?? null, documentNumberLast4: a.identity?.documentLast4 ?? null,
        },
        credentialSchema: { id: SCHEMA_URL, type: 'JsonSchema2023' },
        credentialStatus: { type: 'DemoRevocationList', revocationNonce },
      };
      const credential = { ...unsigned, proof: [{ type: 'DemoEcdsaP256 (stands in for BJJSignature2021)', signature: await sign(pair, unsigned) }] };
      offer.used = true;
      for (const c of s.issued) if (c.userId === offer.userId && !c.revokedAt) { c.revokedAt = at; c.revokeReason = 'replaced'; } // one live credential per person
      s.issued.push({ userId: offer.userId, credentialId: credential.id, revocationNonce, issuedAt: at, revokedAt: null, revokeReason: null });
      store.set(s);
      return { response: message(TYPES.issuance, did, offer.holderDid, { credential }, request.thid) };
    },
    status(revocationNonce) {
      const c = reconcile().issued.find((x) => x.revocationNonce === revocationNonce);
      return c ? { revoked: !!c.revokedAt, reason: c.revokeReason } : { revoked: true, reason: 'unknown' };
    },
  };
}

async function signedByIssuer(credential, jwk) {
  const { proof, ...unsigned } = credential;
  return checkSignature(jwk, unsigned, proof?.[0]?.signature ?? '');
}

/**
 * The holder wallet. The credential is kept encrypted; its keys cannot be exported.
 *   store: { get(), set(value) }   keys: { pair(name), vault(name) }
 */
export function createWallet({ store, keys, now = () => Date.now() }) {
  const holder = async () => {
    const pair = await keys.pair('holder');
    const jwk = await publicJwk(pair);
    return { pair, jwk, did: await didFor(jwk) };
  };
  const seal = async (credential) => {
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const data = await subtle().encrypt({ name: 'AES-GCM', iv }, await keys.vault('vault'), enc.encode(JSON.stringify(credential)));
    store.set({ iv: b64(iv), data: b64(data) });
  };
  const open = async () => {
    const s = store.get();
    if (!s?.data) return null;
    try {
      return JSON.parse(new TextDecoder().decode(await subtle().decrypt({ name: 'AES-GCM', iv: unb64(s.iv) }, await keys.vault('vault'), unb64(s.data))));
    } catch { return null; }
  };
  return {
    holder,
    open,
    remove: () => store.set({}),
    async accept(offer, issuer) {
      const h = await holder();
      const request = message(TYPES.fetch, h.did, offer.from, { id: offer.body.credentials[0].id }, offer.id);
      const { response } = await issuer.issue({ request, signature: await sign(h.pair, request), holderJwk: h.jwk });
      const { credential } = response.body;
      const id = await issuer.identity();
      if (credential.issuer !== id.did || !(await signedByIssuer(credential, id.jwk))) no('BAD_ISSUER_SIGNATURE', 'The credential was not signed by PRUUF, so the wallet rejected it.');
      if (credential.credentialSubject.id !== h.did) no('WRONG_SUBJECT', 'That credential belongs to another wallet.');
      await seal(credential);
      return { request, response, credential };
    },
    /** Change the stored credential without re-signing it, to show that it stops working. Demo only. */
    async tamper() {
      const c = await open();
      if (!c) no('EMPTY_WALLET', 'There is no credential to change.');
      c.credentialSubject.assuranceLevel = c.credentialSubject.assuranceLevel === 3 ? 2 : 3;
      await seal(c);
    },
    /** Answer a verifier's request. Call only after the person has agreed. */
    async present(request, issuer) {
      const c = await open();
      if (!c) no('EMPTY_WALLET', 'This wallet has no PRUUF credential yet.');
      const h = await holder();
      const id = await issuer.identity();
      // What the circuit would enforce. The wallet refuses to build a proof that is not true.
      if (!(await signedByIssuer(c, id.jwk))) no('BAD_ISSUER_SIGNATURE', 'The credential was altered, so no proof can be made from it.');
      if (c.credentialSubject.id !== h.did) no('WRONG_SUBJECT', 'That credential belongs to another wallet.');
      if (Date.parse(c.expirationDate) <= now()) no('EXPIRED', 'The credential has expired. Verify with PRUUF again.');
      if (issuer.status(c.credentialStatus.revocationNonce).revoked) no('REVOKED', 'PRUUF has withdrawn this credential.');
      const scope = request.body.scope[0];
      const min = scope.query.credentialSubject.assuranceLevel.$gt + 1;
      if (c.credentialSubject.assuranceLevel < min) no('LEVEL_TOO_LOW', 'Your verification level is below what this service asks for.');
      const proof = {
        id: scope.id,
        circuitId: scope.circuitId,
        simulated: true,
        pub_signals: {
          issuer: id.did,
          queryHash: await sha256(canonical(scope.query)),
          revocationRoot: await issuer.revocationRoot(),
          // Same wallet + same service = same value; another service sees a different one.
          nullifier: await sha256(`${h.did}|${request.from}`),
        },
      };
      const response = message(TYPES.response, `did:demo:pairwise:${proof.pub_signals.nullifier.slice(0, 16)}`, request.from, { nonce: request.body.nonce, scope: [proof] }, request.thid);
      const pairwise = await keys.pair(`pair:${request.from}`);
      return { response, signature: await sign(pairwise, response), responseJwk: await publicJwk(pairwise) };
    },
  };
}

/** A relying party. It keeps its own requests and accepts each answer once. */
export function createVerifier({ store, issuer, now = () => Date.now() }) {
  const load = () => ({ requests: {}, ...store.get() });
  return {
    async createRequest(key) {
      const v = VERIFIERS[key] ?? no('UNKNOWN_VERIFIER', 'Unknown service.');
      const { did } = await issuer.identity();
      const query = { allowedIssuers: [did], type: CREDENTIAL_TYPE, context: SCHEMA_URL, credentialSubject: { assuranceLevel: { $gt: v.minLevel - 1 } } };
      const request = message(TYPES.request, verifierDid(key), undefined, {
        reason: v.what,
        nonce: uuid(),
        callbackUrl: `https://${key}.example.invalid/callback`,
        scope: [{ id: 1, circuitId: CIRCUIT, query }],
      });
      const s = load();
      s.requests[request.id] = { key, request, expiresAt: now() + REQUEST_TTL, answeredAt: null };
      store.set(s);
      return request;
    },
    get: (id) => load().requests[id] ?? null,
    async verify({ response, signature, responseJwk }) {
      const s = load();
      const r = s.requests[response.thid];
      if (!r) no('UNKNOWN_REQUEST', 'This answer does not match any request.');
      if (r.answeredAt) no('REPLAY', 'This answer was already used once. A copied answer is refused.');
      if (now() > r.expiresAt) no('REQUEST_EXPIRED', 'The request expired. Start again.');
      if (response.body.nonce !== r.request.body.nonce || response.to !== r.request.from) no('WRONG_REQUEST', 'This answer was made for a different request.');
      if (!(await checkSignature(responseJwk, response, signature))) no('BAD_SIGNATURE', 'The answer was changed after the wallet signed it.');
      const scope = r.request.body.scope[0];
      const p = response.body.scope[0];
      const { did } = await issuer.identity();
      if (p.circuitId !== scope.circuitId || p.pub_signals.queryHash !== (await sha256(canonical(scope.query)))) no('WRONG_QUERY', 'The proof answers a different question.');
      if (p.pub_signals.issuer !== did) no('UNTRUSTED_ISSUER', 'The credential comes from an issuer this service does not trust.');
      if (p.pub_signals.revocationRoot !== (await issuer.revocationRoot())) no('STALE_STATUS', 'PRUUF changed its revocation list after this proof was made. Try again.');
      r.answeredAt = now();
      store.set(s);
      return { ok: true, key: r.key, nullifier: p.pub_signals.nullifier };
    },
  };
}
