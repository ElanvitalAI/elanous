// SIM-WORLD supervisors · SUP-RES-OPS-SCRIPTS-ABSORB (0.4.2 P1):
// Exercises all 4 absorbed operational scripts (host-maint, vm-auto, res-util, train-manager) + script->kit map +
// actor-attributed ops ledger + RES-OPS-ZERO-LOGIC-RATCHET (0 logic lines across all thin wrappers) across seeds
// and both engines (legacy + graph).
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { checkResOpsZeroLogicRatchet } from '../../../../scripts/ratchets/res-ops-zero-logic.js';
import {
  appendResOpsLedger,
  collectResUtil,
  evaluateVmAuto,
  loadResOpsScriptMap,
  readResOpsLedger,
  runHostMaintDrain,
  runHostMaintRestore,
  runTrainManagerTick,
} from '../../../kit/res-ops/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runResOpsAbsorb(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  // 1. Verify script -> kit map and zero-logic ratchet on the live repository.
  const ratchetViolations = checkResOpsZeroLogicRatchet(REPO);
  if (ratchetViolations.length > 0) {
    return fail('res-ops-zero-logic-ratchet-failed', ratchetViolations);
  }
  const map = loadResOpsScriptMap(REPO);
  if (map.scripts.length !== 4) {
    return fail('res-ops-script-map-count', map.scripts.map((s) => s.scriptId));
  }

  const root = ctx.universeRoot;
  const nowMs = Date.parse('2026-12-01T00:00:00.000Z') + ctx.seed * 60_000;
  const cfgPath = join(root, 'config.json');
  const rosterPath = join(root, 'train-hosts.tsv');
  const initialCfg = `${JSON.stringify({ taskAgent: { parentHostDrained: [] } }, null, 2)}\n`;
  const initialRoster = '# host\trole\tc2\tc3\tc4\tc5\tc6\tadmit\tnote\nsim-host-a\tworker\t0\t0\t0\t0\t0\tyes\tok\nsim-hq\thq\t0\t0\t0\t0\t0\tyes\thq\n';
  writeFileSync(cfgPath, initialCfg, 'utf8');
  writeFileSync(rosterPath, initialRoster, 'utf8');

  // 2. host-maint: refuse primary HQ without receipt, drain & restore worker atomically.
  const hqRefused = runHostMaintDrain({
    stateRoot: root,
    actor: 'RES',
    host: 'sim-hq',
    configPath: cfgPath,
    rosterPath,
    isPrimaryHqHost: true,
    failoverReceiptPath: join(root, 'NO-FAILOVER-RECEIPT'),
  });
  const drained = runHostMaintDrain({
    stateRoot: root,
    actor: 'RES',
    host: 'sim-host-a',
    configPath: cfgPath,
    rosterPath,
  });
  if (hqRefused.ok || !drained.ok || !drained.previous) {
    return fail('host-maint-drain-mismatch', { hqRefused, drained });
  }
  const restored = runHostMaintRestore({
    stateRoot: root,
    actor: 'RES',
    host: 'sim-host-a',
    configPath: cfgPath,
    rosterPath,
    previous: drained.previous,
  });
  if (!restored.ok || readFileSync(cfgPath, 'utf8') !== initialCfg || readFileSync(rosterPath, 'utf8') !== initialRoster) {
    return fail('host-maint-restore-equivalence-failed', { restored });
  }

  // 3. vm-auto: persisted queue trigger starts cloud-primary with actor attribution.
  const busy = [
    { host: 'sim-host-a', role: 'local' as const, loadPerCpu: 1.4, activeSlots: 6, capSlots: 3, running: true },
    { host: 'sim-cloud-1', role: 'cloud-primary' as const, loadPerCpu: 0, activeSlots: 0, capSlots: 4, running: false },
  ];
  const vm1 = evaluateVmAuto({
    stateRoot: root,
    actor: 'RES',
    nowMs,
    inWindow: false,
    probes: busy,
    state: { since: {}, idleSince: {} },
    policy: map.policies.vmAuto,
  });
  const vm2 = evaluateVmAuto({
    stateRoot: root,
    actor: 'RES',
    nowMs: nowMs + (map.policies.vmAuto.persistMin + 1) * 60_000,
    inWindow: false,
    probes: busy,
    state: vm1.nextState,
    policy: map.policies.vmAuto,
  });
  if (vm1.action !== 'noop' || vm2.action !== 'start' || vm2.targetVm !== 'sim-cloud-1') {
    return fail('vm-auto-decision-mismatch', { vm1, vm2 });
  }

  // 4. res-util: collect utilization & TSV.
  const util = collectResUtil({
    stateRoot: root,
    actor: 'RES',
    samples: [{ host: 'sim-host-a', activeSlots: 2 + (ctx.seed % 2), capSlots: 4, loadPerCpu: 0.7 }],
    policy: map.policies.resUtil,
  });
  if (util.rows.length !== 1 || !util.tsv.includes('sim-host-a\t')) {
    return fail('res-util-mismatch', util);
  }

  // 5. train-manager: admit queued PR when healthy, refuse on stale heartbeat.
  const tmOk = runTrainManagerTick({
    stateRoot: root,
    actor: 'TRAIN-MANAGER',
    nowMs,
    lanes: [{ laneId: `lane-s${ctx.seed}`, pr: 500 + ctx.seed, active: true, lastHeartbeatMs: nowMs - 60_000 }],
    queuedPrs: [600 + ctx.seed],
    policy: map.policies.trainManager,
  });
  if (!tmOk.ok || tmOk.admittedPrs.length !== 1) {
    return fail('train-manager-mismatch', tmOk);
  }

  // 6. Anonymous actor must be rejected fail-closed.
  let anonRejected = false;
  try {
    appendResOpsLedger(root, {
      actor: 'unknown',
      scriptId: 'res-util',
      action: 'res-util.collect',
      target: 'fleet',
      status: 'ok',
      reason: 'should-fail',
      dryRun: false,
    });
  } catch {
    anonRejected = true;
  }
  if (!anonRejected) return fail('anonymous-actor-not-rejected', {});

  // 7. Verify all 7 actor-attributed rows are persisted cleanly with 0 read failures.
  const ledger = readResOpsLedger(root);
  if (ledger.readFailures.length !== 0 || ledger.entries.length !== 7) {
    return fail('actor-ledger-count-mismatch', { readFailures: ledger.readFailures, count: ledger.entries.length });
  }

  ctx.recorder.event('res-ops-scripts-absorb', {
    seed: ctx.seed,
    engine: ctx.engine,
    scriptsMapped: map.scripts.length,
    ratchetViolations: ratchetViolations.length,
    ledgerEntries: ledger.entries.length,
    anonRejected,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-RES-OPS-SCRIPTS-ABSORB',
    title: 'RES-OPS-SCRIPTS-ABSORB: host-maint/vm-auto/res-util/train-manager script->kit map + actor-attributed ledger + 0-logic thin-wrapper ratchet',
    run: runResOpsAbsorb,
  },
];
