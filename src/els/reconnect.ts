// ELS-CLIENT-RECONNECT-ON-SERVER-RESTART — what an els client does while its server is away (a rail restart, an update, a
// dropped socket): the retry schedule and the give-up window (graphs/policies/els-reconnect.yaml), and the keys typed
// meanwhile, held for the same pane. A malformed pack throws, naming the field — no silent default.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export interface ReconnectPolicy {
  readonly backoffInitialMs: number;
  readonly backoffFactor: number;
  readonly backoffMaxMs: number;
  /** The server may stay away this long before the client gives up with one clear line. */
  readonly giveUpAfterMs: number;
  /** Keys typed while away are held up to this many bytes (the oldest beyond it are dropped and the drop is said). */
  readonly inputHoldMaxBytes: number;
}

export const reconnectPolicyPath = (root = resolve(import.meta.dir, '../..')): string => join(root, 'graphs', 'policies', 'els-reconnect.yaml');

function positiveNumber(value: unknown, field: string, integer = true): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || (integer && !Number.isSafeInteger(value))) throw new Error(`els-reconnect policy: ${field} must be a positive ${integer ? 'integer' : 'number'}`);
  return value;
}

export function parseReconnectPolicy(text: string): ReconnectPolicy {
  const raw = parse(text) as { version?: unknown; reconnect?: Record<string, unknown> } | null;
  if (!raw || typeof raw !== 'object' || raw.version !== 1) throw new Error('els-reconnect policy: version must be 1');
  const body = raw.reconnect ?? {};
  const policy = {
    backoffInitialMs: positiveNumber(body.backoff_initial_ms, 'reconnect.backoff_initial_ms'),
    backoffFactor: positiveNumber(body.backoff_factor, 'reconnect.backoff_factor', false),
    backoffMaxMs: positiveNumber(body.backoff_max_ms, 'reconnect.backoff_max_ms'),
    giveUpAfterMs: positiveNumber(body.give_up_after_ms, 'reconnect.give_up_after_ms'),
    inputHoldMaxBytes: positiveNumber(body.input_hold_max_bytes, 'reconnect.input_hold_max_bytes'),
  };
  if (policy.backoffFactor < 1) throw new Error('els-reconnect policy: reconnect.backoff_factor must be at least 1');
  if (policy.backoffMaxMs < policy.backoffInitialMs) throw new Error('els-reconnect policy: reconnect.backoff_max_ms must be at least backoff_initial_ms');
  return policy;
}

let cached: ReconnectPolicy | undefined;
export function loadReconnectPolicy(path?: string): ReconnectPolicy {
  if (!path && cached) return cached;
  const file = path ?? reconnectPolicyPath();
  if (!existsSync(file)) throw new Error(`els-reconnect policy missing: ${file}`);
  const policy = parseReconnectPolicy(readFileSync(file, 'utf8'));
  if (!path) cached = policy;
  return policy;
}

/** The line a client prints when it gives up: what happened, for how long, and what to do. */
export function giveUpMessage(policy: ReconnectPolicy, reason: string): string {
  const window = policy.giveUpAfterMs >= 60_000 ? `${Math.round(policy.giveUpAfterMs / 60_000)} min` : `${Math.round(policy.giveUpAfterMs / 1000)} s`;
  return `els: the els server did not come back within ${window} (last: ${reason}) — your panes are still held; start the server with \`els serve\` and run \`els\` again`;
}

/**
 * One away spell of the server, and its retry schedule. `away(reason)` marks a failed try (the first one starts the
 * spell); `due()` says whether the next try may run now; `expired()` says the give-up window has passed; `back()` ends
 * the spell. Times come from `now` so the schedule is testable.
 */
export function createReconnectGate(policy: ReconnectPolicy, now: () => number = Date.now) {
  let since: number | undefined;
  let attempts = 0;
  let nextAt = 0;
  let lastReason = '';
  return {
    away(reason: string): void {
      const at = now();
      if (since === undefined) since = at;
      lastReason = reason;
      const wait = Math.min(policy.backoffMaxMs, policy.backoffInitialMs * policy.backoffFactor ** attempts);
      attempts += 1;
      nextAt = at + wait;
    },
    /** The server said it is stopping (a graceful restart): the first try of the spell may run at once. Later announcements
     *  (a re-attach that met the same stopping server again) keep the backoff — no tight loop against a server mid-stop. */
    restartAnnounced(): void { if (attempts <= 1) nextAt = now(); },
    due(): boolean { return since === undefined || now() >= nextAt; },
    /** Milliseconds until the next try may run (0 = now). */
    waitMs(): number { return since === undefined ? 0 : Math.max(0, nextAt - now()); },
    expired(): boolean { return since !== undefined && now() - since >= policy.giveUpAfterMs; },
    isAway(): boolean { return since !== undefined; },
    lastReason(): string { return lastReason; },
    back(): void { since = undefined; attempts = 0; nextAt = 0; lastReason = ''; },
  };
}

/** Keys typed while the server is away, kept in order for the same pane. Beyond the cap the OLDEST bytes go (the
 *  freshest typing is what the person is looking at) and `dropped` counts them so the view can say so. */
export function createInputHold(maxBytes: number) {
  let held = '';
  let dropped = 0;
  return {
    push(bytes: string): void {
      held += bytes;
      const over = Buffer.byteLength(held) - maxBytes;
      if (over > 0) {
        // Cut on a character boundary: drop whole UTF-16 units from the front until the byte length fits.
        let cut = 0; let removed = 0;
        while (removed < over && cut < held.length) { const code = held.codePointAt(cut)!; const unit = code > 0xffff ? 2 : 1; removed += Buffer.byteLength(held.slice(cut, cut + unit)); cut += unit; }
        held = held.slice(cut);
        dropped += removed;
      }
    },
    /** Hand the held keys out once (and forget them and the drop count). */
    drain(): string { const out = held; held = ''; dropped = 0; return out; },
    size(): number { return held.length; },
    dropped(): number { return dropped; },
  };
}
