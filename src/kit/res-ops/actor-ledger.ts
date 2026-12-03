// RES-OPS-SCRIPTS-ABSORB (0.4.2 P1 · §3a):
// Append-only actor-attributed ledger for all absorbed operational resource scripts.
// Fail-closed: rejects empty/anonymous actor strings and never swallows write/read failures.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type ResOpsScriptId = 'host-maint' | 'vm-auto' | 'res-util' | 'train-manager' | 'pool-gate';

export interface ResOpsActorEntry {
  readonly at: string;
  readonly actor: string;
  readonly scriptId: ResOpsScriptId;
  readonly action: string;
  readonly target: string;
  readonly status: 'ok' | 'refused' | 'failed';
  readonly reason: string;
  readonly dryRun: boolean;
  readonly detail?: Readonly<Record<string, unknown>>;
}

export interface ResOpsLedgerReadResult {
  readonly entries: readonly ResOpsActorEntry[];
  readonly readFailures: ReadonlyArray<{ readonly line: number; readonly error: string }>;
}

const ANONYMOUS_ACTORS = new Set(['', 'unknown', 'anonymous', 'none', 'null', 'undefined']);

export function resOpsLedgerPath(stateRoot: string): string {
  return join(stateRoot, 'res-ops', 'actor-ledger.jsonl');
}

export function assertValidActor(actor: string | undefined | null): string {
  const normalized = String(actor ?? '').trim();
  if (!normalized || ANONYMOUS_ACTORS.has(normalized.toLowerCase())) {
    throw new Error('res-ops actor-ledger: non-empty explicit actor is required (no anonymous mutations)');
  }
  return normalized;
}

/**
 * Append one actor-attributed event to `<stateRoot>/res-ops/actor-ledger.jsonl`.
 * Throws synchronously on invalid actor or I/O failure (fail-closed).
 */
export function appendResOpsLedger(
  stateRoot: string,
  entry: Omit<ResOpsActorEntry, 'at'> & { readonly at?: string },
): ResOpsActorEntry {
  const actor = assertValidActor(entry.actor);
  const full: ResOpsActorEntry = {
    at: entry.at ?? new Date().toISOString(),
    actor,
    scriptId: entry.scriptId,
    action: entry.action,
    target: entry.target,
    status: entry.status,
    reason: entry.reason,
    dryRun: entry.dryRun,
    ...(entry.detail ? { detail: entry.detail } : {}),
  };
  const file = resOpsLedgerPath(stateRoot);
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(full)}\n`, { encoding: 'utf8', mode: 0o600 });
  return full;
}

/**
 * Read every actor-attributed ledger row without silently swallowing corrupt lines or I/O failures.
 */
export function readResOpsLedger(stateRoot: string): ResOpsLedgerReadResult {
  const file = resOpsLedgerPath(stateRoot);
  if (!existsSync(file)) return { entries: [], readFailures: [] };
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (error) {
    return {
      entries: [],
      readFailures: [{ line: 0, error: error instanceof Error ? error.message : String(error) }],
    };
  }
  const entries: ResOpsActorEntry[] = [];
  const readFailures: Array<{ line: number; error: string }> = [];
  const lines = raw.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line) as Partial<ResOpsActorEntry>;
      if (typeof parsed.actor !== 'string' || !parsed.actor.trim() || typeof parsed.scriptId !== 'string' || typeof parsed.action !== 'string') {
        readFailures.push({ line: i + 1, error: 'missing required actor/scriptId/action fields' });
        continue;
      }
      entries.push(parsed as ResOpsActorEntry);
    } catch (error) {
      readFailures.push({ line: i + 1, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { entries, readFailures };
}
