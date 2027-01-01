import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  loadFleetConductorPolicy,
  nodePlace,
  readLedger,
  type ConductorDeps,
  type ConductorPorts,
  type GoalRow,
} from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = '86e469ff43d61111111111111111111111111111';

function goalRow(id: string, at: string, template: string): GoalRow {
  return {
    id,
    title: `land repair ${id}`,
    version: 'sim',
    kind: 'land-repair',
    world: 'land',
    priority: 'P0',
    route: 'goal',
    done: '',
    why: '',
    status: 'verified',
    attempts: 0,
    at,
    triedHosts: [],
    goal: template.split('{{id}}').join(id),
  };
}

const originalScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-6752F547F2920B508D83-22347-PROOF',
  title: 'Oversized repair PR #57628 is refused before placement and never fails at harvest',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-31T08:47:00Z');
    const at = now.toISOString();
    const policy = loadFleetConductorPolicy();
    const template = policy.templates['land-repair']!;

    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
      goals: {
        'LAND-REPAIR-57628': goalRow('LAND-REPAIR-57628', at, template),
        'LAND-REPAIR-57629': goalRow('LAND-REPAIR-57629', at, template),
        'LAND-REPAIR-57630': goalRow('LAND-REPAIR-57630', at, template),
      },
      batches: {},
    }));
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({
      run: 'sim-run',
      paths: { local: { 'land-repair': 'mission' }, spot: {} },
      limited: {},
    }));

    const launched: number[] = [];
    const unexpected = () => { throw new Error('unexpected port'); };
    const ports: ConductorPorts = {
      boards: unexpected, throughput: unexpected, boardList: unexpected, boardSet: unexpected, brain: unexpected,
      readBatch: unexpected, pregateStart: unexpected, pregatePoll: unexpected, prReady: unexpected, mail: unexpected,
      hosts: () => ['minih'],
      preemptible: () => false,
      missionAvailable: () => ({ door: 'native', why: 'Codex and GitHub authenticated' }),
      accountPin: () => ({ account: null, why: 'sim' }),
      hqLaneText: () => '',
      repairFacts: ({ pr }) => pr === 57627 ? null : ({ files: Array.from({ length: pr === 57628 ? 61 : 3 }, (_, i) => `file-${i}`), conflict: false }), // source: #65911
      prView: (pr) => pr === 57628
        ? { state: 'OPEN', isDraft: false, head: HEAD, branch: 'fleet/land-repair-57628', title: 'fleet: repair 57628', labels: [], isCrossRepository: false, changedFiles: 16400 }
        : pr === 57629
          ? { state: 'OPEN', isDraft: false, head: HEAD, branch: 'fleet/land-repair-57629', title: 'fleet: repair 57629', labels: [], isCrossRepository: false, changedFiles: policy.foreignPr.fileCap }
          : pr === 57630 || pr === 57627
            ? { state: 'OPEN', isDraft: false, head: HEAD, branch: `fleet/land-repair-${pr}`, title: 'fleet: repair', labels: [], isCrossRepository: false, changedFiles: 16400 }
            : null,
      launch: (_host, _batchId, goals) => {
        for (const g of goals) {
          const m = /^LAND-REPAIR-(\d+)$/.exec(g.id);
          if (m) launched.push(Number(m[1]));
        }
        return { ok: true, detail: 'started' };
      },
      launchMission: (_host, _batch, _goalText, _launch, repairPr) => { if (repairPr !== null) launched.push(repairPr); return { ok: true, id: 'm-1' }; },
      readMission: () => ({ status: 'running', id: 'm-1' }),
    };

    const d: ConductorDeps = {
      dir,
      now,
      policy: { ...policy, yield: { ...policy.yield, explorationShare: 0 } },
      runId: 'fc-202612310847-116717',
      ports,
      // open-pr-snapshot LIST_FIELDS includes changedFiles; listedIn forwards it.
      listedPr: (pr) => pr === 57628
        ? { state: 'OPEN', isDraft: false, head: HEAD, branch: 'fleet/land-repair-57628', title: 'fleet: repair 57628', labels: [], isCrossRepository: false, changedFiles: 16400 }
        : pr === 57629
          ? { state: 'OPEN', isDraft: false, head: HEAD, branch: 'fleet/land-repair-57629', title: 'fleet: repair 57629', labels: [], isCrossRepository: false, changedFiles: policy.foreignPr.fileCap }
          : pr === 57630 || pr === 57627
            ? { state: 'OPEN', isDraft: false, head: HEAD, branch: `fleet/land-repair-${pr}`, title: 'fleet: repair', labels: [], isCrossRepository: false, changedFiles: 16400 }
            : null,
    };

    nodePlace(d);

    const ledger = readLedger(d);
    const events = existsSync(join(dir, 'events.jsonl'))
      ? readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>)
      : [];

    assert.equal(launched.includes(57628), false, 'oversized repair PR #57628 must not be placed');
    assert.deepEqual(launched.sort(), [57629, 57630], 'at the cap and small against main are placed');
    assert.equal(ledger.goals['LAND-REPAIR-57628']?.status, 'carded');
    assert.match(ledger.goals['LAND-REPAIR-57628']?.why ?? '', /oversized-pr: #57628 changes 61 files \(cap 60\)/);
    assert.ok(events.some(e =>
      e.kind === 'foreign-pr-refused'
      && e.cell === 'LAND-REPAIR-57628'
      && e.pr === 57628
      && e.why === 'oversized-pr: #57628 changes 61 files (cap 60)'));
    assert.equal(Object.values(ledger.batches).some(b => b.outcomes?.some(o => o.failureClass === 'oversized-pr')), false);

    nodePlace(d);
    assert.deepEqual(launched.sort(), [57629, 57630], 'a second placement does not launch these repairs twice');

    const unreadDir = join(ctx.universeRoot, 'unread');
    mkdirSync(unreadDir, { recursive: true });
    writeFileSync(join(unreadDir, 'ledger.json'), JSON.stringify({ goals: { 'LAND-REPAIR-57627': goalRow('LAND-REPAIR-57627', at, template) }, batches: {} }));
    writeFileSync(join(unreadDir, 'execution.json'), JSON.stringify({ run: 'sim-run', paths: { local: { 'land-repair': 'mission' }, spot: {} }, limited: {} }));
    const unread = { ...d, dir: unreadDir };
    nodePlace(unread);
    assert.equal(readLedger(unread).goals['LAND-REPAIR-57627']?.status, 'verified', 'unmeasured repair waits');
    assert.match(readFileSync(join(unreadDir, 'events.jsonl'), 'utf8'), /unmeasured-pr: #57627 could not be compared with main/);
    assert.deepEqual(launched.sort(), [57629, 57630]);

    ctx.recorder.event('oversized-repair.refused', { launched, carded: ledger.goals['LAND-REPAIR-57628']?.status });
    return { ok: true };
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [...originalScenarios, { ...originalScenarios[0]!, id: 'GOAL-LAND-REPAIR-65911-PROOF' }];
