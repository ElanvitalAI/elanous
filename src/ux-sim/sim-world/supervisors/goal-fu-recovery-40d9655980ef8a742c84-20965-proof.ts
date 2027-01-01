// GOAL-FU-RECOVERY-40D9655980EF8A742C84-20965-PROOF — A repair ending with cause elsewhere does not file a fleet:outcome failure
import { strict as assert } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { causeId } from '../../../kit/fleet-conductor/cause-elsewhere.js';
import type { EdgeCell } from '../../../kit/fleet-conductor/core-edge-split.js';
import { nodeAutopsy, nodeHarvest, nodeRead, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { addItem, listChecklist } from '../../../release-loop/checklist.js';
import { crossVersionStatusMap } from '../../../release-loop/feature-store.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

const CAUSE_FILE = 'src/ux-sim/elan-sim/scenes/tc-super-agent/TC-MAIL-TO-GOAL.yaml';
const CAUSE_ELSEWHERE_REPLY =
  'CHILD_RESULT LAND-REPAIR-64549 pr=64549 head=677cd97094bc tests=28/0 '
  + `cause elsewhere: ${CAUSE_FILE}, `
  + 'request mail lacks a recognized cause reference and the expected fleet goal is not filed';

const CAUSE_ELSEWHERE_SUMMARY =
  'incomplete blocked · done without artifact: there is no commit and no changed file to ship '
  + '(subagent completed · last tool Bash git diff --check origin/main; git status --short; '
  + 'git rev-parse --short=12 HEAD → 677cd97094bc) · nothing to ship · turns 2 · '
  + `session a00d9714-a102-457b-a9c6-c4b8ca608a5a · last reply: ${CAUSE_ELSEWHERE_REPLY}`;

const REAL_FAILURE_REPLY = 'CHILD_RESULT LAND-REPAIR-64550 pr=64550 head=677cd97094bc tests=28/0 cause elsewhere: ../../etc/passwd, bad';
const REAL_FAILURE_SUMMARY =
  'incomplete blocked · done without artifact: there is no commit and no changed file to ship '
  + `(subagent completed) · nothing to ship · turns 2 · last reply: ${REAL_FAILURE_REPLY}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-40D9655980EF8A742C84-20965-PROOF',
    title: 'A repair ending with cause elsewhere does not file a fleet:outcome failure',
    async run(ctx) {
      const root = ctx.universeRoot;
      const prev = getElanousConfigDirOverride();
      const source = getElanousConfigDirOverrideSource();
      setElanousConfigDir(root);
      try {
        const version = '0.4.12';
        addItem(version, { id: 'STANDS', title: 'standing board item', priority: 'P1', doneCriterion: 'done' });
        const dir = join(root, 'loop-agents', 'fleet-conductor');
        const now = new Date('2026-12-30T21:20:00.000Z');
        const merged = new Set<number>();
        const addedCells: EdgeCell[] = [];
        const r = rig(dir, 'LAND-REPAIR-64549', () => false, {
          boards: () => [version],
          boardList: () => listChecklist(version).items,
          boardPredecessors: () => true,
          cellAdd: (cell: EdgeCell) => {
            addedCells.push(cell);
            if (listChecklist(version).items.some(x => x.id === cell.id)) return 'exists';
            addItem(cell.version, { id: cell.id, title: cell.title, priority: 'P1', doneCriterion: cell.done, body: cell.body });
            return 'added';
          },
          openPrs: () => [{ number: 64549, files: [{ path: 'src/own.ts' }] }],
          mergedPrs: () => merged,
          crossStatus: () => crossVersionStatusMap(),
          mainSubjectsRead: () => [],
          readBatch: () => JSON.stringify({
            plan: { slots: { slots: 5 } },
            envelopes: [
              {
                id: 'LAND-REPAIR-64549',
                state: 'blocked',
                reason: 'done without artifact: there is no commit and no changed file to ship',
                body: 'subagent',
                stage: 'S10',
                summary: CAUSE_ELSEWHERE_SUMMARY,
                reply: CAUSE_ELSEWHERE_REPLY,
              },
              {
                id: 'LAND-REPAIR-64550',
                state: 'blocked',
                reason: 'done without artifact: there is no commit and no changed file to ship',
                body: 'subagent',
                stage: 'S10',
                summary: REAL_FAILURE_SUMMARY,
                reply: REAL_FAILURE_REPLY,
              },
            ],
          }),
        });
        const initial = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8'));
        const template = initial.goals['LAND-REPAIR-64549'];
        const goals = {
          'LAND-REPAIR-64549': {
            ...template,
            id: 'LAND-REPAIR-64549',
            title: 'LAND-REPAIR-64549',
            done: '#64549 passes the light pregate at a new head, is no longer refused for land-repair and leaves draft',
            status: 'placed',
            batch: 'fc-202612302120-113837',
            host: r.hosts[0],
          },
          'LAND-REPAIR-64550': {
            ...template,
            id: 'LAND-REPAIR-64550',
            title: 'LAND-REPAIR-64550',
            done: '#64550 passes the light pregate',
            status: 'placed',
            batch: 'fc-202612302120-113837',
            host: r.hosts[0],
          },
        };
        const batches = {
          'fc-202612302120-113837': {
            id: 'fc-202612302120-113837',
            host: r.hosts[0],
            goals: ['LAND-REPAIR-64549', 'LAND-REPAIR-64550'],
            state: 'placed',
            at: now.toISOString(),
            executionPath: 'subagent',
          },
        };
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches, pregates: {} }));
        nodeHarvest(r.d(now), undefined, new Set(['fc-202612302120-113837']));

        const inboxAfterHarvest = failures(root);
        const causeElsewhereRows = inboxAfterHarvest.filter(row => row.line.includes('LAND-REPAIR-64549'));
        const invalidCauseRows = inboxAfterHarvest.filter(row => row.line.includes('LAND-REPAIR-64550'));

        const autopsy = nodeAutopsy(r.d(now));
        if (!autopsy.decided || typeof autopsy.decided !== 'object' || Array.isArray(autopsy.decided)) {
          throw new Error('Autopsy did not return its decisions');
        }
        const decisions = autopsy.decided as Record<string, unknown>;
        const expectedCauseId = causeId(CAUSE_FILE);
        assert.ok(addedCells.some(c => c.id === expectedCauseId), 'nodeAutopsy must file the cause goal on the board');

        merged.add(777);
        const beforeLand = readLedger(r.d(now));
        beforeLand.goals[expectedCauseId] = { ...template, id: expectedCauseId, version, status: 'done', pr: 777 };
        writeFileSync(join(dir, 'ledger.json'), JSON.stringify(beforeLand));
        await nodeRead(r.d(new Date(now.getTime() + 60_000)));
        const afterLand = readLedger(r.d(new Date(now.getTime() + 60_000)));
        const filedAfterAutopsy = failures(root).filter(row => row.line.includes('LAND-REPAIR-64549')).length;

        ctx.recorder.event('harvest-inbox', {
          causeElsewhereFiled: causeElsewhereRows.length,
          invalidCauseFiled: invalidCauseRows.length,
          autopsyDecision: decisions['LAND-REPAIR-64549'],
          unblockedStatus: afterLand.goals['LAND-REPAIR-64549']?.status,
          filedAfterAutopsy,
        });
        const actual = { causeElsewhereFiled: causeElsewhereRows.length, invalidCauseFiled: invalidCauseRows.length, autopsyDecision: decisions['LAND-REPAIR-64549'], unblockedStatus: afterLand.goals['LAND-REPAIR-64549']?.status, filedAfterAutopsy };
        assert.deepEqual(actual, { causeElsewhereFiled: 0, invalidCauseFiled: 1, autopsyDecision: 'cause elsewhere→wait', unblockedStatus: 'routed', filedAfterAutopsy: 0 }, `unexpected fleet:outcome or handoff for LAND-REPAIR-64549: ${JSON.stringify(actual)} · row=${causeElsewhereRows[0]?.line ?? ''}`);
        assert.equal(afterLand.prereqs?.['LAND-REPAIR-64549'], undefined, 'unblocked repair must clear its prereq row');
        return { ok: true };
      } finally {
        if (prev && source) setElanousConfigDir(prev, source);
        else resetElanousConfigDir();
      }
    },
  },
];
