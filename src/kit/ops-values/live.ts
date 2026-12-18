// OPS-VALUES-LEDGER-DOORS — live: the registry file · the ONE reader hook (withOpsValues) · the ONE write door (setOpsValue /
// unsetOpsValue — `eln ops-value set|unset`) · the derived snapshot ({stateRoot}/ops-values/cache.yaml).
//
// Read path (this PR · OP 12-18 r1d split): readers open the ledger read-only (world.db · memoised by the file mtimes · a host without
// a ledger = the YAML default). The door writes a derived snapshot after each write (generated · rev · fetchedAt · checksum) — readers
// never trust it; `show` reports whether it matches the ledger and `sync` rebuilds it. Money keys, signed writes and the remote
// cache/import path are the follow-up (cell OPS-VALUES-MONEY-KEYS); money keys are `deferred` in the registry and refused here.
// Each reader process records the rev it used per file ({stateRoot}/ops-values/readers/<host>.json) → `eln ops-value show` lag.
// Location = the runtime state root (outside the repo) · per universe (test / ops) like every state file.
// (r1e) the code lives in two halves for review size: reader.ts (registry · snapshot · resolve · withOpsValues) and door.ts (write
// door · sync · show). This module is the one import path every caller uses.
export * from './reader.js';
export * from './door.js';
