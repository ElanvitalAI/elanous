// ELS-TILE-REMOTE-LIVE (0.4.8 P2 · FU of ELS-TILE-MODE #40212):
// Decoupled, non-blocking per-pane remote tile screen poller with per-read timeout and offline state.
// Local tile polling never awaits remote SSH reads, so a slow or hung remote host causes zero local tile stalls.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { ElsResult } from './core.js';
import { boundTileScreen } from './tile-fps.js';

export interface RemoteTilePolicy {
  readonly pollIntervalMs: number;
  readonly readTimeoutMs: number;
}

export interface RemoteTileRow {
  readonly pane: string;
  readonly state: string;
  readonly stale?: boolean;
}

export interface RemoteTilePollerOptions {
  readonly read?: (address: string) => Promise<ElsResult>;
  readonly now?: () => number;
  readonly pollIntervalMs?: number;
  readonly readTimeoutMs?: number;
  readonly maxScreenBytes: number;
  readonly maxScreenLines: number;
  readonly onUpdate: () => void;
}

export interface RemoteTilePollerStats {
  readonly liveUpdates: number;
  readonly timeouts: number;
  readonly failures: number;
  readonly inFlightCount: number;
}

let cachedRemotePolicy: RemoteTilePolicy | null = null;

function positiveMs(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Read remote tile polling cadence & timeout from graphs/policies/els-tile-fps.yaml. */
export function readRemoteTilePolicy(root?: string): RemoteTilePolicy {
  if (!root && cachedRemotePolicy) return cachedRemotePolicy;
  const base = root ?? join(import.meta.dir, '..', '..');
  let tf: Record<string, unknown> = {};
  try {
    const doc = parse(readFileSync(join(base, 'graphs', 'policies', 'els-tile-fps.yaml'), 'utf8')) as { tile_fps?: Record<string, unknown> };
    if (doc?.tile_fps && typeof doc.tile_fps === 'object') tf = doc.tile_fps;
  } catch {
    // Fall back to safe defaults if packaged without policy YAML.
  }
  const policy: RemoteTilePolicy = {
    pollIntervalMs: positiveMs(tf.remote_poll_interval_ms, 1000), // Source: 내부 문서 `CONDUCTOR` ELS-TILE-REMOTE-LIVE 10s SLO
    readTimeoutMs: positiveMs(tf.remote_read_timeout_ms, 2500), // Source: 내부 문서 `CONDUCTOR` ELS-TILE-REMOTE-LIVE read timeout
  };
  if (!root) cachedRemotePolicy = policy;
  return policy;
}

export function createRemoteTilePoller(options: RemoteTilePollerOptions) {
  const defaults = readRemoteTilePolicy();
  const pollIntervalMs = options.pollIntervalMs ?? defaults.pollIntervalMs;
  const readTimeoutMs = options.readTimeoutMs ?? defaults.readTimeoutMs;
  const now = options.now ?? Date.now;

  const screens = new Map<string, string>();
  const offline = new Set<string>();
  const inFlight = new Set<string>();
  const lastAttemptMs = new Map<string, number>();
  const activeTimers = new Set<ReturnType<typeof setTimeout>>();

  let disposed = false;
  let epoch = 0;
  let liveUpdates = 0;
  let timeouts = 0;
  let failures = 0;

  const readWithTimeout = (
    address: string,
    reader: (addr: string) => Promise<ElsResult>,
  ): Promise<{ readonly kind: 'ok'; readonly result: ElsResult } | { readonly kind: 'timeout' } | { readonly kind: 'error' }> => {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        activeTimers.delete(timer);
        resolve({ kind: 'timeout' });
      }, readTimeoutMs);
      activeTimers.add(timer);

      reader(address).then(
        (result) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          activeTimers.delete(timer);
          resolve({ kind: 'ok', result });
        },
        () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          activeTimers.delete(timer);
          resolve({ kind: 'error' });
        },
      );
    });
  };

  const launchRead = (pane: string, currentEpoch: number, reader: (addr: string) => Promise<ElsResult>): void => {
    inFlight.add(pane);
    lastAttemptMs.set(pane, now());
    void readWithTimeout(pane, reader).then((outcome) => {
      inFlight.delete(pane);
      if (disposed || currentEpoch !== epoch) return;

      if (outcome.kind === 'ok' && outcome.result.exitCode === 0) {
        const bounded = boundTileScreen(outcome.result.message, options.maxScreenBytes, options.maxScreenLines);
        const wasOffline = offline.delete(pane);
        const prev = screens.get(pane);
        screens.set(pane, bounded);
        if (wasOffline || prev !== bounded) {
          liveUpdates += 1;
          options.onUpdate();
        }
        return;
      }

      if (outcome.kind === 'timeout') timeouts += 1;
      else failures += 1;
      const changed = !offline.has(pane);
      offline.add(pane);
      if (changed) options.onUpdate();
    });
  };

  return {
    /** Non-blocking sync for currently visible remote tiles: triggers per-pane reads without ever awaiting them. */
    sync(visibleRemoteRows: readonly RemoteTileRow[]): void {
      if (disposed) return;
      const keep = new Set(visibleRemoteRows.map((row) => row.pane));
      for (const pane of [...screens.keys()]) if (!keep.has(pane)) screens.delete(pane);
      for (const pane of [...offline.keys()]) if (!keep.has(pane)) offline.delete(pane);
      for (const pane of [...lastAttemptMs.keys()]) if (!keep.has(pane)) lastAttemptMs.delete(pane);

      let syncChanged = false;
      const tickMs = now();
      for (const row of visibleRemoteRows) {
        if (row.state === 'exited') continue;
        if (row.stale) {
          if (!offline.has(row.pane)) {
            offline.add(row.pane);
            syncChanged = true;
          }
          continue;
        }
        if (!options.read) continue;
        if (inFlight.has(row.pane)) continue;
        const last = lastAttemptMs.get(row.pane);
        if (last !== undefined && tickMs - last < pollIntervalMs) continue;
        launchRead(row.pane, epoch, options.read);
      }
      if (syncChanged) options.onUpdate();
    },

    screen(pane: string): string | undefined {
      return screens.get(pane);
    },

    isOffline(pane: string): boolean {
      return offline.has(pane);
    },

    stats(): RemoteTilePollerStats {
      return {
        liveUpdates,
        timeouts,
        failures,
        inFlightCount: inFlight.size,
      };
    },

    clear(): void {
      epoch += 1;
      screens.clear();
      offline.clear();
      inFlight.clear();
      lastAttemptMs.clear();
      for (const timer of activeTimers) clearTimeout(timer);
      activeTimers.clear();
    },

    dispose(): void {
      disposed = true;
      epoch += 1;
      screens.clear();
      offline.clear();
      inFlight.clear();
      lastAttemptMs.clear();
      for (const timer of activeTimers) clearTimeout(timer);
      activeTimers.clear();
    },
  };
}
