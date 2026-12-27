// RELAY-STATION — HQ relay station baton intake (내부 문서 `WEAVE-DYNAMIC-ELAN` §15).
// Validates size, goal, current batch, base-on-main, and key/never_copy patterns before writing once
// under an HQ-chosen path `relay-station/<goal>/<batch>/<seq>.bundle`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type RelayStationResult =
  | { ok: true; storedName: string; already: boolean; bytes: number }
  | { ok: false; code: string; status: number; detail?: string };

export interface RelayStationConfig {
  /** Root directory where `relay-station/<goal>/<batch>/<seq>.bundle` files are written. */
  stationRoot: string;
  /** Maximum decoded baton size in bytes. */
  maxBytes?: number;
  /** Current active batch id in the fleet ledger. */
  currentBatch: () => string;
  /** Goal leased to the submitting spot/capsule (null = no goal restriction). */
  leasedGoal?: (peer: string, capsule: string) => string | null;
  /** Returns true when `base` is a known commit on `main`. */
  isBaseOnMain: (base: string) => boolean;
  /** Optional extra secret/never_copy patterns to reject. */
  neverCopy?: readonly RegExp[];
}

const GOAL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
const BATCH_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
const SHA_HEX = /^[0-9a-f]{40}$/i;
const DEFAULT_KEY_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9]{20,}\b/,
  /\bghp_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
];

/** Create an HQ relay station handler that validates and stores batons once under HQ-chosen names. */
export function createRelayStation(config: RelayStationConfig) {
  const maxBytes = config.maxBytes ?? 8 * 1024 * 1024;
  const seqByBatch = new Map<string, number>();
  const storedByCommit = new Map<string, string>();
  const keyPatterns = [...DEFAULT_KEY_PATTERNS, ...(config.neverCopy ?? [])];

  return async function handleRelayStation(
    peer: string,
    body: Record<string, unknown>,
    _signal: AbortSignal,
  ): Promise<RelayStationResult> {
    const capsule = typeof body.capsule === 'string' ? body.capsule : '';
    const goal = typeof body.goal === 'string' ? body.goal : '';
    const batch = typeof body.batch === 'string' ? body.batch : '';
    const base = typeof body.base === 'string' ? body.base : '';
    const head = typeof body.head === 'string' ? body.head : '';
    const bundleBase64 = typeof body.bundleBase64 === 'string' ? body.bundleBase64 : '';

    if (typeof body.storedName === 'string' && (/[\\/]|\.\./.test(body.storedName))) {
      return { ok: false, code: 'invalid-stored-name', status: 400 };
    }
    if (!GOAL_ID.test(goal) || !BATCH_ID.test(batch) || !SHA_HEX.test(base) || !SHA_HEX.test(head) || !bundleBase64) {
      return { ok: false, code: 'invalid-baton', status: 400 };
    }

    // §15b order: size -> goal/batch -> base on main -> key/never_copy -> write-once
    const raw = Buffer.from(bundleBase64, 'base64');
    if (raw.byteLength === 0 || raw.byteLength > maxBytes) {
      return { ok: false, code: 'oversized', status: 413 };
    }

    const leased = config.leasedGoal?.(peer, capsule) ?? null;
    if (leased !== null && goal !== leased) {
      return { ok: false, code: 'wrong-goal', status: 403 };
    }

    if (batch !== config.currentBatch()) {
      return { ok: false, code: 'stale-batch', status: 409 };
    }

    if (!config.isBaseOnMain(base)) {
      return { ok: false, code: 'unknown-base', status: 400 };
    }

    const textSample = raw.toString('utf8');
    if (keyPatterns.some((re) => re.test(textSample))) {
      return { ok: false, code: 'key-detected', status: 400 };
    }

    const commitKey = `${goal}/${batch}/${head.toLowerCase()}`;
    const existing = storedByCommit.get(commitKey);
    if (existing) {
      return { ok: true, storedName: existing, already: true, bytes: raw.byteLength };
    }

    const batchKey = `${goal}/${batch}`;
    const seq = (seqByBatch.get(batchKey) ?? 0) + 1;
    seqByBatch.set(batchKey, seq);
    const storedName = `relay-station/${goal}/${batch}/${seq}.bundle`;
    const dest = join(config.stationRoot, storedName);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, raw, { flag: 'wx' });
    storedByCommit.set(commitKey, storedName);
    return { ok: true, storedName, already: false, bytes: raw.byteLength };
  };
}
