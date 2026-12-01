// SIM-WORLD supervisors · WORLD-PHASE-FACT (0.4.7 P1 · TC)
// Proves single world.phase ledger source + kit:phase-guard node:
// - unreadable/missing source -> fail-open unknown + logs.db row (`category='world.phase', event='unknown'`)
// - denied phase published to ledger -> outcome 'skipped' + logs.db row (`category='world.phase', event='skipped'`)
// - allowed phase published to ledger -> outcome 'ok', rail rule matches YAML policy.
import { Database } from 'bun:sqlite';
import { join, resolve } from 'node:path';
import { executeKitNode } from '../../../graph-runner/kit-node-kinds.js';
import { defaultWorldPhasePolicyPath, worldPhaseRailAllowed } from '../../../world-phase/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const POLICY_PATH = defaultWorldPhasePolicyPath(REPO);
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneWorldPhaseFact(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const stateRoot = join(ctx.universeRoot, `world-phase-s${seed}`);
  const artifactsDir = join(stateRoot, 'artifacts');

  // 1) Missing source -> unknown row recorded in logs.db
  const unknownGuard = await executeKitNode({
    kitName: 'phase-guard',
    action: 'guard',
    inputs: {
      stateRoot,
      policyPath: POLICY_PATH,
      deny: ['hard-rehearsal', 'gate-window'],
      graphId: `sim-sched-${seed}`,
      runId: `run-unknown-${seed}`,
    },
    root: stateRoot,
    artifactsDir,
  });
  const unknownPayload = unknownGuard.result as { phase?: string; outcome?: string } | undefined;
  if (!unknownGuard.ok || unknownGuard.outcome !== 'ok' || unknownPayload?.phase !== 'unknown') {
    return fail('unknown-guard-mismatch', JSON.stringify(unknownGuard));
  }

  // 2) Release publisher writes denied phase -> guard returns skipped + logs.db skipped row
  const deniedPhase = seed % 2 === 0 ? 'gate-window' : 'hard-rehearsal';
  const pubDenied = await executeKitNode({
    kitName: 'phase-guard',
    action: 'write',
    inputs: { stateRoot, phase: deniedPhase, source: 'release-sim', ref: `sim-${seed}` },
    root: stateRoot,
    artifactsDir,
  });
  if (!pubDenied.ok) {
    return fail('write-denied-failed', JSON.stringify(pubDenied));
  }

  const deniedGuard = await executeKitNode({
    kitName: 'phase-guard',
    action: 'guard',
    inputs: {
      stateRoot,
      policyPath: POLICY_PATH,
      deny: ['hard-rehearsal', 'gate-window'],
      graphId: `sim-sched-${seed}`,
      runId: `run-denied-${seed}`,
    },
    root: stateRoot,
    artifactsDir,
  });
  if (!deniedGuard.ok || deniedGuard.outcome !== 'skipped') {
    return fail('denied-guard-not-skipped', JSON.stringify(deniedGuard));
  }
  if (worldPhaseRailAllowed({ root: stateRoot, policyPath: POLICY_PATH }) !== false) {
    return fail('rail-should-be-blocked', `phase=${deniedPhase}`);
  }

  // 3) Release publisher switches to dev-normal -> guard allows & rail allowed
  const pubAllowed = await executeKitNode({
    kitName: 'phase-guard',
    action: 'write',
    inputs: { stateRoot, phase: 'dev-normal', source: 'release-sim' },
    root: stateRoot,
    artifactsDir,
  });
  if (!pubAllowed.ok) return fail('write-allowed-failed', JSON.stringify(pubAllowed));

  const allowedGuard = await executeKitNode({
    kitName: 'phase-guard',
    action: 'guard',
    inputs: {
      stateRoot,
      policyPath: POLICY_PATH,
      deny: ['hard-rehearsal', 'gate-window'],
      graphId: `sim-sched-${seed}`,
      runId: `run-allowed-${seed}`,
    },
    root: stateRoot,
    artifactsDir,
  });
  if (!allowedGuard.ok || allowedGuard.outcome !== 'ok') {
    return fail('allowed-guard-failed', JSON.stringify(allowedGuard));
  }
  if (worldPhaseRailAllowed({ root: stateRoot, policyPath: POLICY_PATH }) !== true) {
    return fail('rail-should-be-allowed', 'expected rail=true in dev-normal');
  }

  // 4) Done-when proof: logs.db contains both 'unknown' and 'skipped' rows for world.phase
  const db = new Database(join(stateRoot, 'logs', 'logs.db'), { readonly: true });
  let events: string[] = [];
  try {
    const rows = db
      .query("SELECT event FROM logs WHERE category = 'world.phase' ORDER BY id ASC")
      .all() as Array<{ event: string }>;
    events = rows.map((r) => r.event);
  } finally {
    db.close();
  }
  if (events.length !== 2 || events[0] !== 'unknown' || events[1] !== 'skipped') {
    return fail('logs-db-rows-mismatch', `events=${JSON.stringify(events)}`);
  }

  ctx.recorder.event('sup:world-phase-fact', {
    seed,
    engine: ctx.engine,
    deniedPhase,
    loggedEvents: events,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'WORLD-PHASE-FACT',
    title: 'WORLD-PHASE-FACT: world.phase ledger fact + kit:phase-guard records skipped and unknown rows in logs.db across 5 seeds',
    run: sceneWorldPhaseFact,
  },
];
