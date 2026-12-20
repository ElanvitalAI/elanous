import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../../ux-sim/sim-world/kernel.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../../elanous-config-dir.js';
import { addItem, listChecklist } from '../../release-loop/checklist.js';
import { butlerHome } from '../../judge-butler/memory.js';
import { judgeSceneAuthorLever } from './judge-scene-author.js';
import { selfBreachTick } from './self-breach-act.js';
import type { GoalContract } from '../goal-contract/index.js';

test('judge supplies the missing contract scene through the fleet board', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'scene-supply-'));
  try {
    const only = 'GOAL-JUDGE-SCENE-AUTHOR-SUPPLY-PROOF';
    const result = await runSimWorlds({ worldId: 'supervisors', engine: 'graph', seed: 1, only,
      stateRoot, runId: 'scene-supply', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(r => [r.scenario, r.verdict, r.diffFirstLine, r.observedReason])).toEqual([[only, 'pass', null, null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);

test('the checklist stores a distinct pullable cell per missing ref across restarts', () => {
  const root = mkdtempSync(join('/tmp', 'scene-board-'));
  setElanousConfigDir(root);
  try {
    const version = '9.9.9';
    const id = 'MISSING-PAIR';
    const a = { kind: 'sim', status: 'new', ref: 'supervisors/SYNTH-FIRST' } as const;
    const b = { ...a, ref: 'supervisors/SYNTH-SECOND' };
    const contract: GoalContract = { contract: 'goal-contract@1', goal: id,
      core: [{ id: 'C1', claim: 'Observe a change', security4: 'none', proof: a }],
      edges: [{ id: 'E1', case: 'Retry after restart', expect: 'fixed', proof: b }],
      sim: { device: 'supervisors', status: 'exists' }, universe: [{ id: 'U1', universe: 'test', event: 'Restart', proof: a }] };
    mkdirSync(butlerHome(root), { recursive: true });
    const refused = { cell: id, lane: 'evidence', reason: 'sign-refused', why: '계약 장면 미등록', pr: 12345, head: 'ab'.repeat(20) };
    writeFileSync(join(butlerHome(root), 'last-tick.json'), JSON.stringify({ scaleQueue: [refused, refused] }));
    const lever = 'judge-scene-author';
    for (const [minute, expected] of [[0, 1], [10, 1], [20, 0]] as const) {
      const r = selfBreachTick({ actor: 'JUDGE-BUTLER', stateRoot: root, now: new Date(Date.UTC(2026, 11, 20, 6, minute)),
        flow: { kpi: 'greens_per_hour', dir: 'at_least', value: 0, target: 10 },
        levers: { [lever]: judgeSceneAuthorLever(root, {
          board: () => ({ version, cells: [{ id, contract, status: 'yellow', evidence: 'pull/12345 merged' }, ...listChecklist(version).items],
            add: item => addItem(version, item) }),
          diff: () => '1\t0\tsrc/entry.ts',
        }) } });
      expect(r.pulled.length, JSON.stringify(r.failed)).toBe(expected);
    }
    const items = listChecklist(version).items;
    expect(items.map(i => [i.status, i.dispatchKind, i.disposition, i.contract?.core[0]?.proof.ref])).toEqual([
      ['yellow', 'code', undefined, a.ref], ['yellow', 'code', undefined, b.ref],
    ]);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});
