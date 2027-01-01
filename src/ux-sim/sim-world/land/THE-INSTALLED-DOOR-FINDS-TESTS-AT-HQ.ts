// THE-INSTALLED-DOOR-FINDS-TESTS-AT-HQ. S: a refused pull request gets a repair cell with the rows of its own cell. C (12-31): the loop at HQ runs from the installed build, which
// carries no test files, in a folder that is no repository. The board read three tests that stand on main as «missing» and refused the repair of #51894 96 times. Q: how
// does the board find such a test? A: it also asks main in HQ's own repository. Real: the round, its policy, the checklist and its door, and git. Made up: the pull
// request and a small HQ repository in a folder of its own.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { contractDocumentBlock, type GoalContract } from '../../../kit/goal-contract/index.js';
import { loadRepairCellPolicy, repairCellPass } from '../../../land-graph/repair-cell.js';
import { addItem, listChecklist } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

const V = '9.9.9', ID = 'THE-INSTALLED-DOOR-FINDS-TESTS-AT-HQ', AT_HQ = 'src/sim/only-on-main-at-hq.test.ts', NOWHERE = 'src/sim/nobody-wrote-this.test.ts';
const contract = (ref: string): GoalContract => {
  const proof = { kind: 'test' as const, ref, status: 'exists' as const };
  return { contract: 'goal-contract@1', goal: 'MIX', sim: { device: 'land', status: 'exists' }, core: [{ id: 'C1', claim: 'the share is kept', security4: 'none', proof }],
    edges: [{ id: 'E1', case: 'a reader is missing', expect: 'fixed', proof }],
    universe: [{ id: 'U1', universe: 'test', event: 'a pull request asks for a reader', proof: { kind: 'synthetic', ref: `elanous sim run land/${ID}`, status: 'exists' } }] };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'The installed door finds a test that stands on main at HQ, and still refuses one that nobody wrote', async run(ctx) {
  const prev = getElanousConfigDirOverride(), from = getElanousConfigDirOverrideSource(), before = process.env.ELANOUS_FED_GIT_DIR; setElanousConfigDir(ctx.universeRoot);
  try {
    const hq = join(ctx.universeRoot, 'hq'); mkdirSync(join(hq, 'src/sim'), { recursive: true }); writeFileSync(join(hq, AT_HQ), 'export {};\n');
    for (const args of [['init', '-q', '-b', 'main'], ['add', '.'], ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'a test']]) assert.equal(spawnSync('git', args, { cwd: hq }).status, 0, `git ${args[0]}`);
    process.env.ELANOUS_FED_GIT_DIR = hq;
    let offered = 0;
    const round = (number: number, ref: string) => {
      const pr = { number, head: String(number).padEnd(40, 'c'), base: 'main', draft: false, state: 'OPEN' as const, title: 'fix(review): the mix', author: 'SIM', files: ['src/a.ts'], body: contractDocumentBlock(contract(ref)) };
      return JSON.stringify(repairCellPass({ policy: loadRepairCellPolicy, board: () => ({ version: V, ids: new Set(listChecklist(V).items.map(x => x.id)) }),
        add: (version, input) => { offered++; addItem(version, input); } }, [{ pr: number, head: pr.head, action: 'refuse', cls: 'ratchet-preflight', why: 'a ratchet is red' }] as unknown as Parameters<typeof repairCellPass>[1], new Map([[number, pr]]), [], true).outcomes);
    };
    const seen = Array.from({ length: 10 }, () => round(51894, AT_HQ)), none = round(51895, NOWHERE), cells = listChecklist(V).items;
    ctx.recorder.event('rounds', { first: seen[0], none, offered });
    assert.ok(cells.some(x => x.id === 'LAND-REPAIR-51894'), `the board has no repair cell: ${seen[0]}`); assert.equal(offered, 2, 'a cell on the board was offered again');
    assert.equal(cells.find(x => x.id === 'LAND-REPAIR-51894')!.contract!.core[0]!.proof.ref, AT_HQ, 'the test is named as before');
    assert.ok(!cells.some(x => x.id === 'LAND-REPAIR-51895') && none.includes(NOWHERE), `a test that nobody wrote was taken: ${none}`);
    return { ok: true };
  } catch (e) { return { ok: false, reason: 'a test that stands at HQ is not found, or one that nobody wrote is taken', diff: String(e instanceof Error ? e.message : e).slice(0, 1500) }; }
  finally { if (before === undefined) delete process.env.ELANOUS_FED_GIT_DIR; else process.env.ELANOUS_FED_GIT_DIR = before; if (prev && from) setElanousConfigDir(prev, from); else resetElanousConfigDir(); }
} }];
