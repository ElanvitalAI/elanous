import type { RemoteRunOutcome } from '../../../worker/subagent-overflow.js';
import type { SimWorldRecorder } from '../types.js';

export type RemoteUniverseTransport = 'launcher' | 'prod-command' | 'offline';

interface RemoteUniverseEvidence {
  'rtu-same-sha': { head: string; output: string; lines: string[]; stateRoots: string[]; transport: RemoteUniverseTransport[] };
  'rtu-sha-fetch': { head: string; fetched: string[]; again: string[]; outputs: string[]; transport: RemoteUniverseTransport[] };
  'rtu-dirty-patch': {
    base: string; head: string; patchHash: string | null; output: string; lines: string[];
    cacheKeys: string[]; badExit: number | null; hashMismatch: boolean; transport: RemoteUniverseTransport[];
  };
  'rtu-prod-write': {
    signal: string | null; ledgerRefused: boolean; boot: boolean; realExit: number | null;
    bootRefused: boolean; ledgerBefore: Record<string, string>; ledgerAfter: Record<string, string>;
  };
  'rtu-worker-offline': { head: string; out: RemoteRunOutcome; moves: string[]; transport: RemoteUniverseTransport[] };
  'rtu-prod-parent': {
    command: string | undefined; sentScript: boolean; output: string; logCount: number; cacheKeys: string[]; transport: RemoteUniverseTransport[];
  };
  'rtu-cache-lru': { keys: string[]; left: string[]; lines: string[]; outputs: string[]; transport: RemoteUniverseTransport[] };
}

export function recordRemoteUniverseEvidence<K extends keyof RemoteUniverseEvidence>(
  recorder: SimWorldRecorder, kind: K, data: RemoteUniverseEvidence[K],
): void {
  recorder.event(kind, data);
}
