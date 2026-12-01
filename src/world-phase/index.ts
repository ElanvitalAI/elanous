// WORLD-PHASE-FACT (0.4.7 P1 · TC):
// Single source of truth for world phase:
// - Publisher writes `type: 'phase', kind: 'world.phase', state: <phase>` facts to fed-state/facts.jsonl.
// - Scheduled graphs evaluate `phase-guard` against this ledger fact (retiring phase.py / PHASE.json).
// - Denied phase -> outcome 'skipped' + logs.db row (`category='world.phase', event='skipped'`).
// - Missing/unreadable source -> phase 'unknown', outcome 'ok' (fail-open with warning) + logs.db row (`event='unknown'`).
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { fedStatePath, readFacts, recordFact } from '../fed-state/ledger.js';
import { LogStore } from '../mss/logging/log-store.js';

export const WORLD_PHASES = [
  'land-flood',
  'dev-normal',
  'hard-rehearsal',
  'gate-window',
  'publish',
] as const;

export type WorldPhase = typeof WORLD_PHASES[number];
export type WorldPhaseOrUnknown = WorldPhase | 'unknown';

export interface WorldPhaseRules {
  readonly rail: boolean;
  readonly pin: boolean;
  readonly gc: boolean;
  readonly vmAuto: boolean;
  readonly newAlloc: boolean;
  readonly cloudPool: boolean;
}

export interface WorldPhasePolicy {
  readonly version: number;
  readonly phases: Readonly<Record<WorldPhaseOrUnknown, WorldPhaseRules>>;
}

export interface WorldPhaseSnapshot {
  readonly phase: WorldPhaseOrUnknown;
  readonly source: 'ledger' | 'unknown';
  readonly rules: WorldPhaseRules;
  readonly ts?: string;
  readonly writer?: string;
  readonly warning?: string;
}

export interface PhaseGuardDecision {
  readonly outcome: 'ok' | 'skipped';
  readonly allowed: boolean;
  readonly phase: WorldPhaseOrUnknown;
  readonly source: 'ledger' | 'unknown';
  readonly rules: WorldPhaseRules;
  readonly loggedEvent?: 'skipped' | 'unknown';
  readonly warning?: string;
}

const WORLD_PHASE_SET = new Set<string>(WORLD_PHASES);
const MODULE_REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export function isWorldPhase(value: unknown): value is WorldPhase {
  return typeof value === 'string' && WORLD_PHASE_SET.has(value);
}

export function defaultWorldPhasePolicyPath(repoRoot = MODULE_REPO_ROOT): string {
  return join(resolve(repoRoot), 'graphs', 'policies', 'world-phase.yaml');
}

function parseRules(raw: unknown, phaseName: string): WorldPhaseRules {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`world-phase policy missing rules object for phase '${phaseName}'`);
  }
  const r = raw as Record<string, unknown>;
  return {
    rail: r.rail === true,
    pin: r.pin === true,
    gc: r.gc === true,
    vmAuto: r.vm_auto === true,
    newAlloc: r.new_alloc === true,
    cloudPool: r.cloud_pool === true,
  };
}

export function loadWorldPhasePolicy(policyPath = defaultWorldPhasePolicyPath()): WorldPhasePolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Record<string, unknown>;
  const phasesRaw = raw.phases;
  if (!phasesRaw || typeof phasesRaw !== 'object' || Array.isArray(phasesRaw)) {
    throw new Error('world-phase policy missing phases map');
  }
  const map = phasesRaw as Record<string, unknown>;
  const phases: Record<WorldPhaseOrUnknown, WorldPhaseRules> = {
    'land-flood': parseRules(map['land-flood'], 'land-flood'),
    'dev-normal': parseRules(map['dev-normal'], 'dev-normal'),
    'hard-rehearsal': parseRules(map['hard-rehearsal'], 'hard-rehearsal'),
    'gate-window': parseRules(map['gate-window'], 'gate-window'),
    publish: parseRules(map.publish, 'publish'),
    unknown: parseRules(map.unknown, 'unknown'),
  };
  return {
    version: Number(raw.version ?? 1),
    phases,
  };
}

/** Append a `world.phase` fact into the federation ledger (single writer surface for release/publisher). */
export function recordWorldPhaseFact(input: {
  readonly phase: WorldPhase;
  readonly source?: string;
  readonly seat?: string;
  readonly ref?: string;
  readonly root?: string;
  readonly path?: string;
  readonly ts?: string;
}): { readonly ok: boolean; readonly path: string; readonly phase: WorldPhase } {
  if (!isWorldPhase(input.phase)) {
    throw new Error(`invalid world.phase value '${String(input.phase)}'`);
  }
  const targetPath = input.path ?? (input.root ? fedStatePath(input.root) : fedStatePath());
  const ok = recordFact(
    {
      type: 'phase',
      kind: 'world.phase',
      state: input.phase,
      source: input.source?.trim() || 'release',
      ...(input.seat ? { seat: input.seat } : {}),
      ...(input.ref ? { ref: input.ref } : {}),
      ...(input.ts ? { ts: input.ts } : {}),
    },
    targetPath,
  );
  return { ok, path: targetPath, phase: input.phase };
}

/** Read latest `world.phase` fact from the federation ledger. Missing or unreadable source -> `unknown`. */
export function readWorldPhase(opts: {
  readonly root?: string;
  readonly path?: string;
  readonly policyPath?: string;
} = {}): WorldPhaseSnapshot {
  const policy = loadWorldPhasePolicy(opts.policyPath);
  const ledgerPath = opts.path ?? (opts.root ? fedStatePath(opts.root) : fedStatePath());
  try {
    const { facts } = readFacts({ path: ledgerPath });
    for (let i = facts.length - 1; i >= 0; i -= 1) {
      const f = facts[i]!;
      if (f.type === 'phase' && f.kind === 'world.phase' && isWorldPhase(f.state)) {
        return {
          phase: f.state,
          source: 'ledger',
          rules: policy.phases[f.state],
          ts: f.ts,
          writer: f.source,
        };
      }
    }
    return {
      phase: 'unknown',
      source: 'unknown',
      rules: policy.phases.unknown,
      warning: `world.phase fact not found in ${ledgerPath}`,
    };
  } catch (err) {
    return {
      phase: 'unknown',
      source: 'unknown',
      rules: policy.phases.unknown,
      warning: `world.phase source unreadable: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** Write a phase-guard observation (`skipped` or `unknown`) to `<stateRoot>/logs/logs.db`. Fail-soft. */
export function logWorldPhaseEvent(opts: {
  readonly stateRoot: string;
  readonly event: 'skipped' | 'unknown';
  readonly data: Record<string, unknown>;
  readonly surface?: string;
  readonly ts?: string;
}): boolean {
  try {
    const dbPath = join(opts.stateRoot, 'logs', 'logs.db');
    const store = new LogStore(dbPath);
    try {
      store.insertBatch([
        {
          rec: {
            ts: opts.ts ?? new Date().toISOString(),
            category: 'world.phase',
            event: opts.event,
            data: opts.data,
          },
          surface: opts.surface ?? 'scheduler',
        },
      ]);
      return true;
    } finally {
      store.close();
    }
  } catch {
    return false;
  }
}

/**
 * Evaluate `phase-guard` for a scheduled graph:
 * - Denied phase -> `{ outcome: 'skipped', allowed: false }` + `logs.db` row (`event='skipped'`).
 * - Unreadable/missing source (`unknown`) -> `{ outcome: 'ok', allowed: true }` (fail-open) + `logs.db` row (`event='unknown'`).
 * - Allowed known phase -> `{ outcome: 'ok', allowed: true }`.
 */
export function evaluatePhaseGuard(input: {
  readonly deny?: readonly string[];
  readonly root?: string;
  readonly path?: string;
  readonly policyPath?: string;
  readonly graphId?: string;
  readonly runId?: string;
  readonly surface?: string;
  readonly logToDb?: boolean;
}): PhaseGuardDecision {
  const snap = readWorldPhase({
    root: input.root,
    path: input.path,
    policyPath: input.policyPath,
  });
  const deny = new Set((input.deny ?? []).map((p) => p.trim()).filter(Boolean));
  const shouldLog = input.logToDb !== false && Boolean(input.root);

  if (snap.phase !== 'unknown' && deny.has(snap.phase)) {
    if (shouldLog && input.root) {
      logWorldPhaseEvent({
        stateRoot: input.root,
        event: 'skipped',
        surface: input.surface,
        data: {
          graphId: input.graphId ?? 'unknown-graph',
          runId: input.runId ?? 'unknown-run',
          phase: snap.phase,
          source: snap.source,
          deny: [...deny],
        },
      });
    }
    return {
      outcome: 'skipped',
      allowed: false,
      phase: snap.phase,
      source: snap.source,
      rules: snap.rules,
      loggedEvent: 'skipped',
    };
  }

  if (snap.phase === 'unknown') {
    if (shouldLog && input.root) {
      logWorldPhaseEvent({
        stateRoot: input.root,
        event: 'unknown',
        surface: input.surface,
        data: {
          graphId: input.graphId ?? 'unknown-graph',
          runId: input.runId ?? 'unknown-run',
          phase: 'unknown',
          source: 'unknown',
          warning: snap.warning ?? 'world.phase source unreadable',
        },
      });
    }
    return {
      outcome: 'ok',
      allowed: true,
      phase: 'unknown',
      source: 'unknown',
      rules: snap.rules,
      loggedEvent: 'unknown',
      warning: snap.warning,
    };
  }

  return {
    outcome: 'ok',
    allowed: true,
    phase: snap.phase,
    source: snap.source,
    rules: snap.rules,
  };
}

/** Rail check backed by `world.phase` ledger fact (returns null if no ledger fact exists yet). */
export function worldPhaseRailAllowed(opts: {
  readonly root?: string;
  readonly path?: string;
  readonly policyPath?: string;
} = {}): boolean | null {
  const snap = readWorldPhase(opts);
  if (snap.source !== 'ledger') return null;
  return snap.rules.rail;
}
