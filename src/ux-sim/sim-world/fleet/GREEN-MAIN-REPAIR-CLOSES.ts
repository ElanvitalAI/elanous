// GREEN-MAIN-REPAIR-CLOSES — a mission that repairs one failing test asks that test before it asks a brain (12-23: two missions found it green, said so
// in the words the goal asks for, and were run three times each and given up). Real: the place node, the mission worker, its store, git, the test
// runner and the harvest. Synthetic: the server's room and the brain, which only counts how often it was asked.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { simCellContract } from './cell-contract.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'GREEN-MAIN-REPAIR-CLOSES', AT = Date.parse('2026-12-24T00:00:00.000Z');
const body = (n: number) => `import { expect, test } from 'bun:test';\ntest('part works', () => { expect(1).toBe(${n}); });\n`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A mission whose test is green on main ends with that receipt before a brain is asked',
  async run(ctx) {
    const root = ctx.universeRoot, git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const origin = join(root, 'origin.git'), repo = join(root, 'repo');
    mkdirSync(origin, { recursive: true }); git(origin, 'init', '-q', '--bare', '-b', 'main'); git(root, 'clone', '-q', origin, repo); mkdirSync(join(repo, 'src'));
    writeFileSync(join(repo, 'src/green.test.ts'), body(1)); writeFileSync(join(repo, 'src/red.test.ts'), body(2));
    git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'main'); git(repo, 'push', '-q', 'origin', 'HEAD:main');
    const head = git(repo, 'rev-parse', 'HEAD'), policy = loadFleetConductorPolicy();

    /** One goal from the queue to its end. `test` = the file it names · null = a goal that names none. */
    const go = async (id: string, test: string | null, agent: 'codex' | 'acp-hq-relay' = 'codex', says?: string, why = 'failure-inbox sim', done = 'Reproduce first. If already green, close with test evidence without opening a PR.') => {
      const dir = join(root, id, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
      const goal = { id, title: id, version: '0.0.7', kind: test ? 'main-red' : 'implement', external: true, world: 'fleet', priority: 'P0', route: 'goal', why, repairKey: 'sim', status: 'verified', at: new Date(AT).toISOString(), attempts: 0, triedHosts: [], files: [`docs/${id}.md`],
        done, goal: `${id} — repair\n\nTask: ${test ? JSON.stringify({ kind: 'test', ref: `${test} > part works` }) : 'x'}\n\n${contractDocumentBlock(simCellContract(id))}\n` } as unknown as GoalRow;
      writeFileSync(ledgerPath({ dir }), JSON.stringify({ goals: { [id]: goal }, batches: {}, pregates: {} }));
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission', repair: 'mission', 'main-red': 'mission' }, spot: {} }, limited: {} }));
      let text = '', ended: { status: string; summary: string; testedGreen?: true } | null = null;
      const d = { dir, runId: 'sim', now: new Date(AT + 60_000), policy: { ...policy, placement: { ...policy.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0 } },
        ports: { hosts: () => ['sim-host'], preemptible: () => false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, host: '', why: 'sim' }), prView: () => null,
          mail: () => true, openRepairs: () => [], missionAvailable: () => ({ door: 'native', why: 'sim' }), cellBodies: () => new Map(), crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [],
          readMission: () => ended ? { ...ended, id: 'm1' } : { status: 'running', id: 'm1' },
          launch: () => { throw new Error('the capsule door was used'); }, launchMission: (_h: string, _b: string, said: string) => { text = said; return { ok: true, id: 'm1' }; } } } as unknown as ConductorDeps;
      await nodePlace(d);
      assert.ok(text, `${id} was not launched: ${readFileSync(join(dir, 'events.jsonl'), 'utf8').slice(-1500)}`);

      // The server: its worker gets exactly this text.
      const home = join(root, id, 'server'), out = join(home, 'answer'); mkdirSync(home, { recursive: true });
      const store = createMissionOutStore(home), m = store.create({ agent, cwd: repo, prompt: text, ...(says ? {} : { deliverable: 'code' }), outputPath: join(home, 'internal'), targetOutputPath: out });
      let asked = 0;
      await runMissionOutWorker(home, m.missionId, async r => { asked++; if (!says) return { code: 1, stderr: 'no brain here', turns: 1 }; writeFileSync(r.outputPath, says); return { code: 0, stderr: '', turns: 2 }; }, { bodyOrder: a => [a], seat: async () => null });
      const now = store.read(m.missionId)!, reply = store.replies(m.missionId).find(r => r.done)?.text;
      ended = now.status === 'completed' && reply ? { status: 'done', summary: reply, ...(now.testedGreen ? { testedGreen: true } : {}) } : { status: 'failed', summary: String(now.error) };
      nodeHarvest({ ...d, now: new Date(AT + 600_000) });
      const l = readLedger({ dir }), row = l.goals[id]!, outcome = Object.values(l.batches)[0]?.outcomes?.[0];
      ctx.recorder.event('end', { id, asked, status: now.status, reply, goal: row.status, outcome });
      return { asked, status: now.status, reply, row, outcome, file: now.status === 'completed' ? readFileSync(out, 'utf8') : null };
    };

    // The recovery cell itself must close only on the measured green test, without a PR.
    const cellId = 'FU-MAIN-8AE57491DCF96266723E';
    const cell = await go(cellId, 'src/green.test.ts');
    const expected = [0, 'completed', 'done', `test green ${head} 1 pass 0 fail`, 'closed-with-evidence', `CHILD_RESULT ${cellId} pr=none test-green ${head} 1 pass 0 fail`];
    const observed = [cell.asked, cell.status, cell.row.status, cell.row.greenReceipt, cell.outcome?.class, cell.reply?.split('\n').at(-1)];
    assert.ok(JSON.stringify(observed) === JSON.stringify(expected), `the green recovery cell did not close with test evidence and no PR: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);

    // C1: The test is green on main. No brain is asked, nothing is committed, and the goal is done with what the run measured.
    const green = await go('GREEN-A', 'src/green.test.ts');
    assert.deepEqual([green.asked, green.status], [0, 'completed']);
    assert.match(green.reply!, new RegExp(`CHILD_RESULT GREEN-A pr=none test-green ${head} 1 pass 0 fail$`, 'u'));
    assert.equal(green.file, green.reply);
    assert.deepEqual([green.row.status, green.row.greenReceipt, green.outcome?.class], ['done', `test green ${head} 1 pass 0 fail`, 'closed-with-evidence']);
    for (const [id, why] of [['REVIVAL', 'revived'], ['DOCTOR', 'RUN-DOCTOR repaired'], ['RETRY', 'retry after failure']] as const) {
      const r = await go(id, 'src/green.test.ts', 'codex', undefined, why);
      assert.deepEqual([r.asked, r.row.status, r.outcome?.class], [0, 'done', 'closed-with-evidence'], id);
    }
    const required = await go('PR-REQUIRED', 'src/green.test.ts', 'codex', undefined, 'retry', 'If already green, close with test evidence without opening a PR. PR is required.');
    assert.notEqual(required.row.status, 'done');
    // E1: the same through the relay agent, whose end otherwise needs a commit.
    assert.deepEqual([(await go('GREEN-B', 'src/green.test.ts', 'acp-hq-relay')).row.status], ['done']);
    // E2: red, not there, or no test named: the body starts as before and the goal is not closed.
    for (const [id, test] of [['RED-A', 'src/red.test.ts'], ['GONE-A', 'src/gone.test.ts'], ['PLAIN-A', null]] as const) {
      const r = await go(id, test);
      assert.equal(r.asked, 1, `${id}: a brain has to look`);
      assert.notEqual(r.row.status, 'done', id);
    }
    const two = await go('TWO-TESTS', 'src/green.test.ts and src/red.test.ts');
    assert.equal(two.asked, 1);
    assert.notEqual(two.row.status, 'done');
    // E4: the test is red and the brain writes the line of a green one. The worker's row judge refuses to end on a red test (asked 3, failed);
    // and if a completed body still emits test-green without a worker run, HQ believes the run, not the line.
    const said = await go('SAID-A', 'src/red.test.ts', 'codex', `All is well.\nCHILD_RESULT SAID-A pr=none test-green ${head} 1 pass 0 fail`);
    assert.deepEqual([said.asked, said.status, said.row.status === 'done', said.row.greenReceipt, /gave up with work left: TEST: src\/red\.test\.ts passes — red/.test(said.row.summary ?? '')], [3, 'failed', false, undefined, true], JSON.stringify(said));
    const saidPlain = await go('SAID-B', null, 'codex', `All is well.\nCHILD_RESULT SAID-B pr=none test-green ${head} 1 pass 0 fail`);
    assert.deepEqual([saidPlain.asked, saidPlain.status, saidPlain.row.status === 'done', saidPlain.row.greenReceipt, saidPlain.outcome?.failureClass], [1, 'completed', false, undefined, 'green-said-not-run'], JSON.stringify(saidPlain));
    // E3: the check leaves no folder behind.
    assert.equal(git(repo, 'worktree', 'list', '--porcelain').match(/^worktree /gmu)?.length, 1);
    return { ok: true };
  },
}];
