import type { Config } from './config.js';
import type { Db } from './db/index.js';
import type { Kv } from './lib/kv.js';
import type { Keys } from './lib/crypto.js';
import type { PhoneVerifier } from './providers/phone.js';
import type { SmsGateway } from './providers/sms.js';
import type { IdvProvider } from './providers/idv/types.js';
import type { EvidenceVault } from './providers/evidence.js';

/** Everything a service needs, passed explicitly so tests can swap any piece. */
export interface Ctx {
  cfg: Config;
  db: Db;
  kv: Kv;
  keys: Keys;
  phone: PhoneVerifier;
  sms: SmsGateway;
  idv: IdvProvider;
  vault: EvidenceVault;
  now: () => Date;
}
