// GOAL-FU-RECOVERY-A3285CC67FE31BEBBC45-21337-PROOF — Repairs naming cause elsewhere are not filed as fleet:outcome failures
import { strict as assert } from 'node:assert';
import { mkdirSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { conditionRest } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import { tellUnnamed, type ConductorDeps, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const recoveryScenario: SimWorldScenario = {
  id: 'GOAL-FU-RECOVERY-A3285CC67FE31BEBBC45-21337-PROOF',
  title: 'Repairs naming cause elsewhere are not filed as fleet:outcome failures',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-30T23:04:00.000Z');
    const causeElsewhereReason = 'incomplete blocked · done without artifact: there is no commit and no changed file to ship (subagent completed · last tool Bash git rev-parse --short=12 HEAD; git status --short --branch; git diff --name-only → ## HEAD (no branch)) · nothing to ship · turns 2 · session f69b56ab-0165-47cf-a92a-eab23b843e3d · last reply: CHILD_RESULT LAND-REPAIR-63567 pr=63567 head=4be062a79377 tests=36/3 cause elsewhere: src/land-graph/win-receipt-runner.test.ts, fake carrier lacks census and memory-watch responses; src/ux-sim/sim-world/desktop/prl-transport-deploy-retry.ts, snapshot calls omit the fake carrier; src/land-graph/win-scenario-fanout-restore.sim.test.ts, fake carrier and census responses are missing';
    const brokenCauseReason = 'incomplete blocked · done without artifact: there is no commit and no changed file to ship (subagent completed) · last reply: CHILD_RESULT LAND-REPAIR-99999 pr=99999 head=4be062a79377 cause elsewhere: ../outside.ts, bad path';
    const ledger = {
      goals: {
        'LAND-REPAIR-63567': { done: '#63567 passes the light pregate at a new head, is no longer refused for land-repair and leaves draft' },
        'LAND-REPAIR-99999': { done: 'Repair #99999' },
      },
      batches: {
        b: {
          id: 'b',
          host: 'spot',
          state: 'harvested',
          at: now.toISOString(),
          finishedAt: now.toISOString(),
          goals: ['LAND-REPAIR-63567', 'LAND-REPAIR-99999', 'EMPTY-FAIL', 'UNKNOWN-FAIL'],
          outcomes: [
            { goal: 'LAND-REPAIR-63567', class: 'agent-fail', reason: causeElsewhereReason, body: 'subagent', wallMin: 2 },
            { goal: 'LAND-REPAIR-99999', class: 'agent-fail', reason: brokenCauseReason, body: 'subagent', wallMin: 2 },
            { goal: 'EMPTY-FAIL', class: 'agent-fail', reason: '', body: 'subagent', wallMin: 1 },
            { goal: 'UNKNOWN-FAIL', class: 'agent-fail', reason: 'unknown', body: 'subagent', wallMin: 1 },
          ],
        },
      },
    } as unknown as Ledger;
    const deps = { dir, now, runId: ctx.scenarioId, ports: {}, policy: { cards: { from: 'FLEET-CONDUCTOR' } } } as unknown as ConductorDeps;

    // W3: repeated execution must not duplicate records or lose any real failure.
    tellUnnamed(deps, ledger);
    tellUnnamed(deps, ledger);

    const rows = failures(ctx.universeRoot);
    const observed = rows.map(row => [row.ref, row.line, row.count]);
    ctx.recorder.event('fleet-outcome-cause-elsewhere', { observed });

    // C1: LAND-REPAIR-63567 with a valid `cause elsewhere:` is NOT filed as a fleet:outcome failure.
    if (rows.some(row => row.line.includes('LAND-REPAIR-63567'))) {
      return simWorldFailure('cause-elsewhere-filed', `cause elsewhere repair was filed as fleet:outcome: ${JSON.stringify(observed)}`);
    }

    // W2 & W3: broken cause-elsewhere, empty reason, and unknown result are each filed once (never zero/passed/done).
    assert.deepEqual(observed, [
      ['fleet:outcome', 'LAND-REPAIR-99999 changed nothing · asked for: Repair #99999 · last reply: CHILD_RESULT LAND-REPAIR-99999 pr=99999 head=4be062a79377 cause elsewhere: ../outside.ts, bad path', 1],
      ['fleet:outcome', 'Failure without detail', 1],
      ['fleet:outcome', 'unknown', 1],
    ]);
    // Simulate a cut after the inbox write but before the ledger was saved.
    const retryRoot = join(ctx.universeRoot, 'restart');
    const retryDir = join(retryRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(retryDir, { recursive: true });
    const before = JSON.parse(JSON.stringify(ledger)) as Ledger;
    for (const row of before.batches.b!.outcomes!) delete row.inboxCase;
    const restarted = JSON.parse(JSON.stringify(before)) as Ledger;
    const retryDeps = { ...deps, dir: retryDir };
    tellUnnamed(retryDeps, before);
    tellUnnamed(retryDeps, restarted);
    assert.deepEqual(failures(retryRoot).map(row => row.count), [1, 1, 1]);

    // A failed inbox write must leave the outcome available for the next round.
    const unreadRoot = join(ctx.universeRoot, 'unread');
    const unreadDir = join(unreadRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(unreadDir, { recursive: true });
    const obstruction = join(unreadRoot, 'failure-inbox.jsonl');
    mkdirSync(obstruction);
    const unreadLedger = JSON.parse(JSON.stringify(before)) as Ledger;
    for (const row of unreadLedger.batches.b!.outcomes!) delete row.inboxCase;
    tellUnnamed({ ...deps, dir: unreadDir }, unreadLedger);
    assert.equal(unreadLedger.batches.b!.outcomes![1]!.inboxCase, undefined);
    rmdirSync(obstruction);
    tellUnnamed({ ...deps, dir: unreadDir }, unreadLedger);
    assert.deepEqual(failures(unreadRoot).map(row => row.count), [1, 1, 1]);

    // Exhaust the harvest time budget before the first record, then retry on the next round.
    const timeoutRoot = join(ctx.universeRoot, 'timeout');
    const timeoutDir = join(timeoutRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(timeoutDir, { recursive: true });
    const timeoutLedger = JSON.parse(JSON.stringify(unreadLedger)) as Ledger;
    for (const row of timeoutLedger.batches.b!.outcomes!) delete row.inboxCase;
    let clockCalls = 0;
    // source: src/kit/fleet-conductor/graph-nodes.ts TELL_BUDGET_MS
    tellUnnamed({ ...deps, dir: timeoutDir }, timeoutLedger, () => clockCalls++ === 0 ? 0 : 5000);
    assert.equal(timeoutLedger.batches.b!.outcomes![1]!.inboxCase, undefined);
    tellUnnamed({ ...deps, dir: timeoutDir }, timeoutLedger);
    assert.deepEqual(failures(timeoutRoot).map(row => row.count), [1, 1, 1]);

    // Main's condition receipts must remain alongside the recovery behavior.
    const goal = { contract: { core: [{ id: 'C1', claim: 'repair works' }] } } as Parameters<typeof conditionRest>[0];
    const rest = conditionRest(goal, 'DONE_CONDITION C1 not-done still waiting');
    if (!rest?.includes('C1: repair works (not-done: still waiting)')) return simWorldFailure('condition-lost', String(rest));
    if (conditionRest(goal, 'DONE_CONDITION C1 proven tested') !== null) return simWorldFailure('condition-not-cleared', 'proven condition remained open');
    ctx.recorder.event('repair-and-condition-receipt', { rest });

    // A named cause must not hide an independently reported failed check.
    const checkRoot = join(ctx.universeRoot, 'failed-check');
    const checkDir = join(checkRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(checkDir, { recursive: true });
    const checkLedger = JSON.parse(JSON.stringify(ledger)) as Ledger;
    for (const row of checkLedger.batches.b!.outcomes!) delete row.inboxCase;
    checkLedger.batches.b!.outcomes![0]!.reason = 'incomplete blocked · failed check: src/a.test.ts > it works — error: expected 1 · turns 1 · last reply: CHILD_RESULT LAND-REPAIR-63567 pr=63567 cause elsewhere: src/b.ts, a separate defect';
    tellUnnamed({ ...deps, dir: checkDir }, checkLedger);
    assert.equal(failures(checkRoot).some(row => row.line === 'The check of LAND-REPAIR-63567 failed: src/a.test.ts > it works — error: expected 1'), true);
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  recoveryScenario,
  { ...recoveryScenario, id: 'GOAL-LAND-REPAIR-65257-PROOF', title: 'Recovery and condition receipts work together' },
];
