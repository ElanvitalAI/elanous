// GOAL-FU-RECOVERY-5E131F8785D18A5C1DF2-23172-PROOF — Fleet outcome failures strip started-from capsule prefix before recording
import { strict as assert } from 'node:assert';
import { mkdirSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { codeMemberScene } from '../fleet/subagent-code-member.js';
import { tellUnnamed, type ConductorDeps, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const STARTED_SHA = 'e5cdf273755fc72c75b61ecb4efc6637560a5b25';
const HEADLINE = '**Partially repaired; the two reported failures remain reproducible with the older gate base.**';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-5E131F8785D18A5C1DF2-23172-PROOF',
    title: 'Fleet outcome failures strip started-from capsule prefix before recording',
    async run(ctx) {
      const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const now = new Date('2026-12-31T18:42:00.000Z');
      const reasonWithPrefix = [
        `started-from=${STARTED_SHA}`,
        HEADLINE,
        "Commit 'd4bba3fca324' restores 14 files that the earlier merge had inadvertently reverted from local 'origin/main'.",
        'CHILD_RESULT LAND-REPAIR-65588 pr=65588 head=d4bba3fca324 tests=186/0 local-main gates pass; older-base gates remain 184/2.',
        'BODY_RATCHETS red: test/rules-contract.test.ts · scripts/ratchets/ops-values-yaml-only.test.ts',
        `CAPSULE_SHIP LAND-REPAIR-65588 branch=capsule/61dea992-19a head=e977bca6ec6aae2e7c2125d94b89f4042a6ba460 original=${STARTED_SHA}`,
      ].join('\n');
      const ledger = {
        goals: {
          'LAND-REPAIR-65588': { done: 'Repair #65588' },
          'ONLY-PREFIX': { done: 'Repair empty' },
          'BLANK-AFTER-PREFIX': { done: 'Repair ratchets' },
          'GREEN-AFTER-PREFIX': { done: 'Run focused test' },
        },
        batches: {
          'fc-202612311842-118133': {
            id: 'fc-202612311842-118133',
            host: 'spot-gcp-12311528-d516780e',
            state: 'harvested',
            at: now.toISOString(),
            finishedAt: now.toISOString(),
            goals: ['LAND-REPAIR-65588', 'ONLY-PREFIX', 'BLANK-AFTER-PREFIX', 'GREEN-AFTER-PREFIX'],
            outcomes: [
              { goal: 'LAND-REPAIR-65588', class: 'agent-fail', reason: reasonWithPrefix, body: 'subagent', wallMin: 3 },
              { goal: 'ONLY-PREFIX', class: 'agent-fail', reason: `started-from=${STARTED_SHA}`, body: 'subagent', wallMin: 1 },
              { goal: 'BLANK-AFTER-PREFIX', class: 'agent-fail', reason: `started-from=${STARTED_SHA}\n\n   \nBODY_RATCHETS red: test/a.test.ts`, body: 'subagent', wallMin: 1 },
              { goal: 'GREEN-AFTER-PREFIX', class: 'agent-fail', reason: `started-from=${STARTED_SHA}\nCHILD_RESULT GREEN-AFTER-PREFIX pr=none test-green ${'a'.repeat(40)} 6 pass 0 fail`, body: 'subagent', wallMin: 1 },
            ],
          },
        },
      } as unknown as Ledger;
      const deps = { dir, now, runId: ctx.scenarioId, ports: {}, policy: { cards: { from: 'FLEET-CONDUCTOR' } } } as unknown as ConductorDeps;

      // Repeated execution must not duplicate records or emit started-from=<sha> as the failure line.
      tellUnnamed(deps, ledger);
      tellUnnamed(deps, ledger);

      const rows = failures(ctx.universeRoot);
      const observed = rows.map(row => [row.ref, row.line, row.count]);
      ctx.recorder.event('fleet-outcome-started-from', { observed });

      const bareStartedFrom = rows.find(row => row.line.startsWith('started-from='));
      if (bareStartedFrom) {
        return simWorldFailure('started-from-recorded', `fleet:outcome recorded capsule started-from prefix as failure line: ${bareStartedFrom.line}`);
      }

      assert.deepEqual(observed, [
        ['fleet:outcome', HEADLINE, 1],
        ['fleet:outcome', 'Failure without detail', 1],
        ['fleet:outcome', 'BODY_RATCHETS red: test/a.test.ts', 1],
      ]);
      assert.equal(rows[0]!.evidence?.includes(`started-from=${STARTED_SHA}`), true);

      // Simulate a cut after writing to failure-inbox before saving the ledger.
      const retryRoot = join(ctx.universeRoot, 'restart');
      const retryDir = join(retryRoot, 'loop-agents', 'fleet-conductor');
      mkdirSync(retryDir, { recursive: true });
      const before = JSON.parse(JSON.stringify(ledger)) as Ledger;
      for (const row of before.batches['fc-202612311842-118133']!.outcomes!) delete row.inboxCase;
      const restarted = JSON.parse(JSON.stringify(before)) as Ledger;
      tellUnnamed({ ...deps, dir: retryDir }, before);
      tellUnnamed({ ...deps, dir: retryDir }, restarted);
      assert.deepEqual(failures(retryRoot).map(row => row.count), [1, 1, 1]);

      // An obstructed failure-inbox write must leave inboxCase unset and succeed on retry.
      const unreadRoot = join(ctx.universeRoot, 'unread');
      const unreadDir = join(unreadRoot, 'loop-agents', 'fleet-conductor');
      mkdirSync(unreadDir, { recursive: true });
      const obstruction = join(unreadRoot, 'failure-inbox.jsonl');
      mkdirSync(obstruction);
      const unreadLedger = JSON.parse(JSON.stringify(before)) as Ledger;
      for (const row of unreadLedger.batches['fc-202612311842-118133']!.outcomes!) delete row.inboxCase;
      tellUnnamed({ ...deps, dir: unreadDir }, unreadLedger);
      assert.equal(unreadLedger.batches['fc-202612311842-118133']!.outcomes![0]!.inboxCase, undefined);
      rmdirSync(obstruction);
      tellUnnamed({ ...deps, dir: unreadDir }, unreadLedger);
      assert.deepEqual(failures(unreadRoot).map(row => row.count), [1, 1, 1]);

      return { ok: true };
    },
  },
  {
    id: 'GOAL-LAND-REPAIR-66489-PROOF',
    title: 'Mixed code placement and failure recording both survive the repair',
    async run(ctx) {
      const mixed = await codeMemberScene(join(ctx.universeRoot, 'mixed'), 'push-wrap-mixed');
      ctx.recorder.event('mixed-code-placement', mixed);
      if (!mixed.ok || !('placed' in mixed) || !('by' in mixed) || !('opened' in mixed)) {
        return simWorldFailure(JSON.stringify(mixed), 'Mixed code batch did not finish its repair');
      }
      assert.deepEqual(mixed.placed, { batch: ['member', 'next'], kind: 'subagent', env: { ELANOUS_CAPSULE_BODY_WRAP: 'member' } });
      assert.deepEqual(mixed.by, { member: { walked: true, repaired: true }, next: { walked: false, repaired: false } });
      assert.equal(mixed.opened.length, 2);
      return simWorldScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'outcomes') });
    },
  },
];
