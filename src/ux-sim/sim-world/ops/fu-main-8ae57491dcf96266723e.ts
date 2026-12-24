// FU-MAIN-8AE57491DCF96266723E — legacyVersions sorts semver ascending so history returns 0.2.9 before 0.2.10
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { listChecklist, type Checklist } from '../../../release-loop/checklist.js';
import * as features from '../../../release-loop/feature-store.js';
import { nodeAutopsy, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { simWorldScenarios as testFirstScenarios } from '../fleet/MISSION-ASKS-TEST-FIRST.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'FU-MAIN-8AE57491DCF96266723E';

function fleetChecks(root: string) {
  const now = new Date('2026-12-23T12:00:00Z');
  const later = new Date('2026-12-23T12:01:00Z');
  let answer: string | null = null;
  const failure = rig(join(root, 'failure', 'loop-agents', 'fleet-conductor'), CELL, () => false, { readBatch: () => answer });
  failure.hosts = ['worker-a', 'worker-b'];
  nodePlace(failure.d(now));
  const first = failure.launches[0];
  answer = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: CELL, state: 'failed', summary: 'error: unable to write file src/x.ts: No space left on device' }] });
  nodeHarvest(failure.d(later));
  nodeAutopsy(failure.d(later));
  const requeued = readLedger(failure.d(later)).goals[CELL];
  nodePlace(failure.d(later));
  const second = failure.launches[1];

  const head = 'a'.repeat(40);
  let prAnswer: string | null = null;
  const pr = rig(join(root, 'pr', 'loop-agents', 'fleet-conductor'), CELL, () => false, {
    readBatch: () => prAnswer,
    prView: () => ({ state: 'OPEN', head, isDraft: false }),
  });
  pr.hosts = ['worker-c'];
  nodePlace(pr.d(now));
  prAnswer = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: CELL, state: 'done', summary: `CHILD_RESULT ${CELL} pr=321 head=${head}` }] });
  nodeHarvest(pr.d(later));
  const ledger = readLedger(pr.d(later));
  const batch = Object.values(ledger.batches)[0];
  return {
    replacement: { first, requeued, second },
    harvested: { goal: ledger.goals[CELL], batch },
    replacementOk: !!first && requeued?.status === 'verified' && requeued.infraRequeues === 1 && !!second && second.batch !== first.batch && second.goals.some(g => g.id === CELL),
    harvestOk: batch?.state === 'harvested' && batch.outcomes?.some(o => o.goal === CELL && o.class === 'pr') === true && ledger.goals[CELL]?.pr === 321,
  };
}

function writeFixture(root: string, version: string): void {
  const data: Checklist = {
    version,
    released: '0.2.6',
    dev: '0.2.10-dev.1',
    items: [
      {
        id: 'L13e',
        title: 'Original Title',
        status: 'yellow',
        disposition: 'move',
        owner: 'OP',
        evidence: '#123',
        updatedAt: '2026-10-01T00:00:00Z',
        updatedBy: 'OP',
      },
    ],
    history: [
      {
        at: '2026-10-01T00:00:00Z',
        by: 'OP',
        id: 'L13e',
        field: 'add',
        from: null,
        to: 'original',
        released: '0.2.6',
        dev: '0.2.10-dev.1',
      },
    ],
  };
  const folder = join(root, 'release', version);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'checklist.json'), JSON.stringify(data));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-8AE57491DCF96266723E',
    title: 'legacyVersions sorts semver ascending so history returns 0.2.9 before 0.2.10',
    async run(ctx) {
      const ledgerRoot = join(ctx.universeRoot, 'ledger');
      mkdirSync(ledgerRoot, { recursive: true });
      writeFixture(ledgerRoot, '0.2.10');
      writeFixture(ledgerRoot, '0.2.9');

      setElanousConfigDir(ledgerRoot);
      let versions: string[] = [];
      let title029: string | undefined;
      let title0210: string | undefined;
      try {
        versions = features.history('L13e').map((entry) => entry.version);
        features.retitle('L13e', 'New Title', 'OP');
        title029 = listChecklist('0.2.9').items[0]?.title;
        title0210 = listChecklist('0.2.10').items[0]?.title;
      } finally {
        resetElanousConfigDir();
      }

      const testFirstRoot = join(ctx.universeRoot, 'test-first');
      mkdirSync(testFirstRoot, { recursive: true });
      const testFirst = await testFirstScenarios[0]!.run({ ...ctx, universeRoot: testFirstRoot });
      const fleet = fleetChecks(join(ctx.universeRoot, 'fleet'));
      const checks = [
        {
          name: 'C1-test-first-and-evidence-close',
          ok: testFirst.ok,
          detail: testFirst,
          reason: 'expected the real mission to reproduce the test and close green with evidence but not close red',
        },
        {
          name: 'E1-cell-second-placement',
          ok: fleet.replacementOk,
          detail: fleet.replacement,
          reason: `the failed cell was not placed again: expected requeued=verified and a distinct second batch with ${CELL}, observed ${JSON.stringify({ status: fleet.replacement.requeued?.status, first: fleet.replacement.first?.batch, second: fleet.replacement.second?.batch, goals: fleet.replacement.second?.goals.map(g => g.id) })}`,
        },
        {
          name: 'U1-cell-open-pr-outcome',
          ok: fleet.harvestOk,
          detail: fleet.harvested,
          reason: `the open PR was not harvested for ${CELL}: expected harvested batch, pr outcome and PR 321, observed ${JSON.stringify({ state: fleet.harvested.batch?.state, outcomes: fleet.harvested.batch?.outcomes?.map(o => ({ goal: o.goal, class: o.class })), pr: fleet.harvested.goal?.pr })}`,
        },
        {
          name: 'E1-infra-failure-replacement',
          ok: fleet.replacementOk,
          detail: fleet.replacement,
          reason: 'expected the failed first capsule to be requeued and placed in a second batch',
        },
        {
          name: 'U1-open-pr-harvest',
          ok: fleet.harvestOk,
          detail: fleet.harvested,
          reason: 'expected the conductor to harvest this cell as a PR outcome',
        },
        {
          name: 'history-semver-order',
          ok: versions.length === 2 && versions[0] === '0.2.9' && versions[1] === '0.2.10',
          detail: versions,
          reason: `expected history versions ['0.2.9', '0.2.10'], got ${JSON.stringify(versions)}`,
        },
        {
          name: 'retitle-unifies-unvisited-boards',
          ok: title029 === 'New Title' && title0210 === 'New Title',
          detail: { title029, title0210 },
          reason: `expected both boards retitled to 'New Title', got ${JSON.stringify({ title029, title0210 })}`,
        },
      ];

      for (const check of checks) ctx.recorder.event('fu-main-8ae57491dcf96266723e.check', check);
      ctx.recorder.event('simkit.metric', {
        checks: checks.length,
        passed: checks.filter((c) => c.ok).length,
      });

      const failed = checks.find((check) => !check.ok);
      return failed
        ? { ok: false, reason: failed.reason, diff: `${failed.reason}\n${JSON.stringify(failed.detail)}` }
        : { ok: true };
    },
  },
];
