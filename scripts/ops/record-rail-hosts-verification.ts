import { recordRailVerification, runRailVerificationCommand, type RailVerificationPlan } from './rail-verification-evidence.js';

const [worldHostsCheckout, scheduleAndPinCheckout] = Bun.argv.slice(2);
if (!worldHostsCheckout || !scheduleAndPinCheckout) {
  console.error('Usage: bun scripts/ops/record-rail-hosts-verification.ts <world-hosts-checkout> <schedule-and-pin-checkout>');
  process.exit(2);
}

// Use the same isolated kernel entry as the repository's inline SimKit tests.
const sim = (world: string, scenario: string) => ['bun', '-e', `
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runSimWorlds } from './src/ux-sim/sim-world/kernel.ts';
const stateRoot = mkdtempSync(join(tmpdir(), 'rail-verification-'));
try {
  const summary = await runSimWorlds({
    worldId: ${JSON.stringify(world)}, only: ${JSON.stringify(scenario)},
    seed: 1, engine: 'both', stateRoot, runId: 'rail-verification',
    expectBaseFile: null, isolate: 'inline',
  });
  const scenarios = summary.scenarios.map(({ scenario, engine, verdict, observedReason, diffFirstLine }) =>
    ({ scenario, engine, verdict, observedReason, diffFirstLine }));
  const ok = summary.ok && scenarios.length === 2 && scenarios.every(row => row.verdict === 'pass');
  console.log(JSON.stringify({ ok, scenarios, counts: summary.counts, events: summary.events }));
  if (!ok) process.exitCode = 1;
} finally {
  rmSync(stateRoot, { recursive: true, force: true });
}
`];

const plans: readonly [string, RailVerificationPlan][] = [
  [worldHostsCheckout, {
    scenarios: [
      'The install graph uses world-facts host selection and installs the pinned SHA on a newly registered spot worker.',
      'An empty registry or unsafe hostname is rejected before installation or a new pin.',
    ],
    focusedTest: ['bun', 'test', 'src/ux-sim/sim-world/ops/rail-hosts-from-world-facts.sim.test.ts',
      'scripts/ops/rail-pin-scripts.test.ts', 'src/kit/ops-work/ops-work.test.ts'],
    simKit: sim('ops', 'RAIL-HOSTS-FROM-WORLD-FACTS-1'),
  }],
  [scheduleAndPinCheckout, {
    scenarios: [
      'A migrated cron failure marks the graph failed and leaves the success stamp untouched.',
      'Generated triggers remain registerable during a cron migration.',
    ],
    focusedTest: ['bun', 'test', 'src/loops/host-schedule-apply.test.ts', 'src/loops/host-schedule-internal.test.ts'],
    simKit: sim('supervisors', 'HQ-MOVE-TRIGGERS-MIGRATE'),
  }],
  [scheduleAndPinCheckout, {
    scenarios: [
      'A partial rail advances global desired only when targeting eligible Linux headquarters.',
      'The rail pins and verifies the exact SHA, locks concurrent runs, and rolls back on mismatch.',
      'Catch-up admits world-facts workers and refuses ineligible hosts or unreadable facts.',
    ],
    focusedTest: ['bun', 'test', 'src/kit/stage-ledger/rail-desired.test.ts', 'scripts/ops/rail-pin-scripts.test.ts'],
    simKit: sim('supervisors', 'RAIL-PIN-DESIRED-SHA'),
  }],
];

const records = plans.map(([cwd, plan]) =>
  recordRailVerification(plan, argv => runRailVerificationCommand(cwd, argv)),
);
console.log(JSON.stringify({ cell: 'RAIL-HOSTS-FROM-WORLD-FACTS-4', bunVersion: Bun.version, records }, null, 2));
if (records.some(record => record.focusedTest.status !== 0 || record.simKit.status !== 0)) process.exitCode = 1;
