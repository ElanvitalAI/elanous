// APP-TRAFFIC-CAP-TRANSPORT-FU (0.4.19):
// Transport-level rejection for repeated over-cap 429 offenders outside the normal Request->Response app-host path:
// - Tracks over-cap 429 hits per `(client / app)` key within a sliding window (bounded LRU map).
// - Once a key reaches `dropThreshold` over-cap 429s in `windowMs`, enters a transport-drop cooldown (`cooldownMs`).
// - During cooldown:
//   * Relay public requests are rejected before slot allocation or app-host forwarding with `Connection: close`
//     and invoke the transport-drop hook (`onTransportDrop`).
//   * Raw TCP/socket listeners can call `enforceOverCapSocketGate(guard, key, socket, nowMs)` to immediately
//     destroy the socket (`socket.destroy()`) outside Request->Response so the app host spends zero work.

export interface OverCapTransportGuardConfig {
  /** Number of over-cap 429 responses within `windowMs` before activating transport-level rejection. */
  readonly dropThreshold: number;
  /** Sliding observation window in milliseconds. */
  readonly windowMs: number;
  /** Transport-level drop cooldown duration in milliseconds. */
  readonly cooldownMs: number;
  /** Maximum tracked keys to prevent unbounded memory growth under DDoS. */
  readonly maxTrackedKeys: number;
}

export interface OverCapTransportDecision {
  readonly blocked: boolean;
  readonly key: string;
  readonly recent429Count: number;
  readonly blockedUntilMs: number | null;
}

export interface OverCapTransportStats {
  readonly total429Recorded: number;
  readonly totalTransportDrops: number;
  readonly activeBlockedKeys: number;
  readonly trackedKeys: number;
}

export interface DestroyableSocketLike {
  readonly destroyed?: boolean;
  destroy(error?: Error): void;
}

interface TrackedEntry {
  timestamps: number[];
  blockedUntilMs: number | null;
}

export class OverCapTransportGuard {
  readonly #cfg: OverCapTransportGuardConfig;
  readonly #entries = new Map<string, TrackedEntry>();
  #total429Recorded = 0;
  #totalTransportDrops = 0;

  constructor(config: OverCapTransportGuardConfig) {
    if (!Number.isInteger(config.dropThreshold) || config.dropThreshold < 1) {
      throw new Error('dropThreshold must be a positive integer');
    }
    if (!Number.isFinite(config.windowMs) || config.windowMs <= 0) {
      throw new Error('windowMs must be positive');
    }
    if (!Number.isFinite(config.cooldownMs) || config.cooldownMs <= 0) {
      throw new Error('cooldownMs must be positive');
    }
    if (!Number.isInteger(config.maxTrackedKeys) || config.maxTrackedKeys < 1) {
      throw new Error('maxTrackedKeys must be a positive integer');
    }
    this.#cfg = config;
  }

  #evictIfNeeded(): void {
    while (this.#entries.size >= this.#cfg.maxTrackedKeys) {
      const oldestKey = this.#entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.#entries.delete(oldestKey);
    }
  }

  #pruneEntry(entry: TrackedEntry, nowMs: number): void {
    const cutoff = nowMs - this.#cfg.windowMs;
    entry.timestamps = entry.timestamps.filter((t) => t > cutoff);
    if (entry.blockedUntilMs !== null && nowMs >= entry.blockedUntilMs) {
      entry.blockedUntilMs = null;
    }
  }

  /** Record an over-cap 429 hit and activate transport-level cooldown when threshold is crossed. */
  recordOverCap429(key: string, nowMs: number): OverCapTransportDecision {
    this.#total429Recorded++;
    let entry = this.#entries.get(key);
    if (!entry) {
      this.#evictIfNeeded();
      entry = { timestamps: [], blockedUntilMs: null };
    } else {
      // Refresh LRU insertion order
      this.#entries.delete(key);
    }
    this.#pruneEntry(entry, nowMs);
    entry.timestamps.push(nowMs);

    if (entry.timestamps.length >= this.#cfg.dropThreshold) {
      entry.blockedUntilMs = nowMs + this.#cfg.cooldownMs;
    }

    this.#entries.set(key, entry);
    return {
      blocked: entry.blockedUntilMs !== null && nowMs < entry.blockedUntilMs,
      key,
      recent429Count: entry.timestamps.length,
      blockedUntilMs: entry.blockedUntilMs,
    };
  }

  /** Check whether an incoming request/socket should be dropped immediately at transport level. */
  checkTransportDrop(key: string, nowMs: number): OverCapTransportDecision {
    const entry = this.#entries.get(key);
    if (!entry) {
      return { blocked: false, key, recent429Count: 0, blockedUntilMs: null };
    }
    this.#pruneEntry(entry, nowMs);
    const blocked = entry.blockedUntilMs !== null && nowMs < entry.blockedUntilMs;
    if (blocked) {
      this.#totalTransportDrops++;
    } else if (entry.timestamps.length === 0) {
      this.#entries.delete(key);
    }
    return {
      blocked,
      key,
      recent429Count: entry.timestamps.length,
      blockedUntilMs: entry.blockedUntilMs,
    };
  }

  resetKey(key: string): void {
    this.#entries.delete(key);
  }

  getStats(nowMs: number): OverCapTransportStats {
    let activeBlockedKeys = 0;
    for (const entry of this.#entries.values()) {
      if (entry.blockedUntilMs !== null && nowMs < entry.blockedUntilMs) {
        activeBlockedKeys++;
      }
    }
    return {
      total429Recorded: this.#total429Recorded,
      totalTransportDrops: this.#totalTransportDrops,
      activeBlockedKeys,
      trackedKeys: this.#entries.size,
    };
  }
}

/**
 * Raw socket gate usable outside Request->Response (e.g. TCP listener or app-host transport layer).
 * Immediately destroys the underlying socket when the key is in over-cap transport cooldown.
 */
export function enforceOverCapSocketGate(
  guard: OverCapTransportGuard,
  key: string,
  socket: DestroyableSocketLike,
  nowMs: number,
): OverCapTransportDecision {
  const decision = guard.checkTransportDrop(key, nowMs);
  if (decision.blocked && !socket.destroyed) {
    socket.destroy();
  }
  return decision;
}
