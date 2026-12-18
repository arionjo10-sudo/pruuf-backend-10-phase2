import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JPEG, makeHarness, type Harness } from './helpers/harness.js';

let h: Harness;
beforeAll(async () => { h = await makeHarness({ IDV_ATTEMPTS_PER_DAY: '1' }); });
afterAll(async () => h.close());

async function ready() {
  const s = await h.signIn();
  await h.bindDevice(s.token);
  return s;
}
const start = (token: string, documentType = 'national_id') => h.call('POST', '/v1/verification/start', { token, body: { documentType, test: { scenario: 'pass' } } });

describe('weak connections', () => {
  it('sending the same photo twice after a lost response is accepted, not an error', async () => {
    const { token } = await ready();
    const id = (await start(token)).body.idvSessionId;
    const a = await h.upload(`/v1/verification/${id}/document/front`, token, JPEG);
    const b = await h.upload(`/v1/verification/${id}/document/front`, token, JPEG);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(b.body.nextStep).toBe('back');
    await h.upload(`/v1/verification/${id}/document/back`, token, JPEG);
    const l1 = await h.upload(`/v1/verification/${id}/liveness`, token, JPEG, { metadata: '{}' });
    const l2 = await h.upload(`/v1/verification/${id}/liveness`, token, JPEG, { metadata: '{}' });
    expect(l2.status).toBe(200);
    expect(l2.body.status?.state ?? l2.body.status).toBe(l1.body.status?.state ?? l1.body.status);
  });

  it('a different photo for a step already done is still refused', async () => {
    const { token } = await ready();
    const id = (await start(token)).body.idvSessionId;
    await h.upload(`/v1/verification/${id}/document/front`, token, JPEG);
    const other = Buffer.concat([JPEG, Buffer.from([0, 1, 2, 3])]);
    const r = await h.upload(`/v1/verification/${id}/document/front`, token, other);
    expect(r.status).toBe(409);
  });

  it('a check cut off part-way resumes where it stopped and is not counted as a new attempt', async () => {
    const { token } = await ready();
    const first = await start(token);
    await h.upload(`/v1/verification/${first.body.idvSessionId}/document/front`, token, JPEG);
    // the connection drops; the app reloads and asks what to continue
    const cur = await h.call('GET', '/v1/verification/current', { token });
    expect(cur.body.current).toMatchObject({ idvSessionId: first.body.idvSessionId, nextStep: 'back' });
    // limit is 1 per day, yet starting again with the same document resumes instead of being refused
    const again = await start(token);
    expect(again.status).toBe(200);
    expect(again.body.resumed).toBe(true);
    expect(again.body.idvSessionId).toBe(first.body.idvSessionId);
    const other = await start(token, 'passport');
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('VERIFICATION_ACTIVE');
  });
});
