// Done-when: A goal that repairs one failing test, whose test is green when its body would start, ends as done with the measured receipt and asks no brain.
// Done-when: The conductor closes that goal from the receipt, also with git's «nothing committed» line behind it.
// Done-when: A test that is still red, or a file that runs no test, starts the body as before.
// Done-when: A goal that names its test in plain words is asked the same way.
// Done-when: A test that is green twice and then red is no proof: its body starts, and its goal says that the test is unsteady.
// Done-when: The body of a test that is red or unsteady reads what the test has just printed on its server, set in and in our own fence; a green one's goal is untouched.
// Done-when: A commit the server cannot fetch asks no brain: the goal goes to another server and no try is counted.
//
// MAIN-RED-ALREADY-GREEN (12-23: 7 of the 20 goals that reached a working brain had nothing left to do, and each was counted as a failure). Real: the row the
// conductor sends, the batch command, git, `bun test` in a folder of its own, and the harvest. Synthetic: the host's room and the brain desk, which has no brain.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { batchGoalFromRow, ledgerPath, loadFleetConductorPolicy, nodeHarvest, readLedger, type BatchRow, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { GREEN_EVIDENCE_PERMISSION } from '../../../kit/failure-inbox/green-permission.js';
import { harvestOutcomes } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import { schedulerKpi } from '../../../kit/fleet-conductor/subagent-scheduler.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const AT = '2026-12-23T00:00:00.000Z', LATER = new Date('2026-12-23T00:10:00.000Z');
const proof = { kind: 'sim', ref: 'fleet/MAIN-RED-ALREADY-GREEN', status: 'new', driver: 'real' };
const contract = { contract: 'goal-contract@1', sim: { device: 'fleet', status: 'exists' }, core: [{ id: 'C1', claim: 'The test is green', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'It is green already', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'A launch', proof }] };
/** What each goal's test file holds on main when the body would start. */
const FILES = {
  GREEN: "import { expect, test } from 'bun:test';\ntest('part works', () => { expect(1).toBe(1); });\ntest('and the rest', () => { expect(2).toBe(2); });\n",
  PROSE: "import { expect, test } from 'bun:test';\ntest('part works', () => { expect(1).toBe(1); });\n",
  RED: "import { expect, test } from 'bun:test';\ntest('part works', () => { expect(1).toBe(2); });\ntest('and the rest', () => { expect(2).toBe(2); });\n",
  EMPTY: "import 'bun:test';\n",
  UNSTEADY: "import { expect, test } from 'bun:test';\nimport { appendFileSync, readFileSync } from 'node:fs';\nconst seen = process.env.TMPDIR + '/unsteady-runs';\ntest('part works', () => { appendFileSync(seen, '.'); expect(readFileSync(seen, 'utf8').length).toBeLessThan(3); });\n",
};
/** A commit no server can fetch. */
const NOWHERE = 'f'.repeat(40);

/** `ahead`: HQ names a commit of main that this server does not hold yet. */
async function run(ctx: SimWorldScenarioContext, ahead: boolean) {
    const root = ctx.universeRoot, git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const origin = join(root, 'origin.git'), repo = join(root, 'repo'); mkdirSync(origin, { recursive: true });
    git(origin, ['init', '-q', '--bare', '-b', 'main']); git(root, ['clone', '-q', origin, repo]); mkdirSync(join(repo, 'src'));
    const files = Object.keys(FILES) as (keyof typeof FILES)[], ids = [...files, ...(ahead ? ['GONE'] : [])];
    for (const id of files) writeFileSync(join(repo, `src/${id.toLowerCase()}.test.ts`), FILES[ahead && id === 'GREEN' ? 'RED' : id]);
    git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'main']); git(repo, ['push', '-q', 'origin', 'HEAD:main']);
    const hq = join(root, 'hq');
    if (ahead) {
      git(root, ['clone', '-q', origin, hq]);
      writeFileSync(join(hq, 'src/green.test.ts'), FILES.GREEN);   // the repair landed after this server's last look
      git(hq, ['commit', '-qam', 'landed a minute ago']); git(hq, ['push', '-q', 'origin', 'HEAD:main']);
    }
    const head = git(ahead ? hq : repo, ['rev-parse', 'HEAD']).trim();
    if (ahead) assert.throws(() => git(repo, ['cat-file', '-e', head]), 'the server holds the commit already');

    // The conductor's own rows, as they leave HQ and as the host reads them.
    const rows = Object.fromEntries(ids.map(id => [id, { id, version: 'sim', priority: 'P0', title: id, kind: 'main-red', external: true, world: 'fleet', done: `The test is green on main. ${GREEN_EVIDENCE_PERMISSION}`, route: 'goal',
      why: 'failure-inbox sim', at: AT, status: 'placed', batch: 'b', attempts: 0, triedHosts: [], goal: `${id}\n\nTask: ${id === 'PROSE' ? 'Resolve the failing test “part works” in src/prose.test.ts, confirming its current result first.' : JSON.stringify({ kind: 'test', ref: `src/${id.toLowerCase()}.test.ts > part works` })}\n` } satisfies GoalRow]));
    const goals = join(root, 'goals.json'); writeFileSync(goals, JSON.stringify(ids.map(id => ({ ...batchGoalFromRow(rows[id]!, rows[id]!.goal!, null), cellId: undefined, contract, ...(ahead ? { base: id === 'GONE' ? NOWHERE : head } : {}) }))));
    const preload = join(root, 'host.ts'), tree = join(import.meta.dir, '../../../..');
    writeFileSync(preload, `import { spyOn } from 'bun:test';
      import * as batch from ${JSON.stringify(join(tree, 'src/worker/fleet-batch.ts'))}; import * as hq from ${JSON.stringify(join(tree, 'src/worker/fleet-hq.ts'))}; import * as brain from ${JSON.stringify(join(tree, 'src/kit/brain-supply/index.ts'))};
      spyOn(hq, 'liveFleetIdentity').mockReturnValue({ hqIdentity: 'other', hqHost: 'hq', remote: () => false });
      spyOn(batch, 'liveBatchHost').mockReturnValue({ hostname: 'pad-1', cpus: 16, load1: 0, totalRamMb: 65536, freeRamMb: 60000 });
      spyOn(brain, 'brainReceiptFor').mockImplementation(async q => { console.error('BRAIN ASKED ' + q.what); return { ok: false, refused: 'no brain here', attempts: [] }; });`);
    const cli = await simCli(['fleet', 'batch', '--goals-file', goals, '--json', '--kind', 'child-harness', '--repo', repo], { mode: 'spawn', allowPaths: [['fleet', 'batch']], stateRoot: root, configRoot: join(root, 'config'),
      env: { BUN_OPTIONS: `--preload ${preload}`, SIM_ROLE: 'other' } });
    assert.match(cli.stdout, /envelopes/, cli.stderr.slice(-1500));
    const envelopes = (JSON.parse(cli.stdout) as { envelopes: { id: string; state: string; summary: string; goal: string; refusal?: string }[] }).envelopes;
    const asked = [...cli.stderr.matchAll(/BRAIN ASKED (.*)/g)].flatMap(m => m[1]!.split(',')).sort();

    // HQ harvests what the host wrote.
    const dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const ledger: Ledger = { goals: rows, pregates: {}, batches: { b: { id: 'b', host: 'synthetic', goals: ids, at: AT, state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local', goalKinds: {} } } };
    writeFileSync(ledgerPath({ dir }), JSON.stringify(ledger));
    const ports = { hosts: () => ['synthetic'], readBatch: () => JSON.stringify({ envelopes }), prView: () => null, crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [] } as unknown as ConductorPorts;
    nodeHarvest({ dir, now: LATER, ports, policy: loadFleetConductorPolicy(), runId: 'sim' });
    const after = readLedger({ dir });
    ctx.recorder.event('ends', { envelopes, asked, outcomes: after.batches.b!.outcomes });

    const green = (id: string) => ['GREEN', 'PROSE'].includes(id), end = envelopes.find(e => e.id === 'GREEN')!;
    assert.match(envelopes.find(e => e.id === 'PROSE')!.summary, /test-green [a-f0-9]{40} 1 pass 0 fail/, `a test named in plain words was not asked: ${JSON.stringify(envelopes.find(e => e.id === 'PROSE')!.goal.slice(-400))}`);
    assert.equal(end.state, 'done', end.summary);
    assert.match(end.summary, new RegExp(`CHILD_RESULT GREEN pr=none test-green ${head} 2 pass 0 fail`));
    assert.match(end.summary, /green on main in 3 of 3 runs/);
    assert.deepEqual(asked, ['EMPTY', 'RED', 'UNSTEADY'], 'a brain was asked for the test that is green or was never read, or not asked for one that is not green');
    assert.deepEqual([...new Set(envelopes.filter(e => !green(e.id)).map(e => e.state))], ['refused']);
    assert.deepEqual(envelopes.filter(e => /is unsteady on/.test(e.goal)).map(e => e.id), ['UNSTEADY'], 'the body is not told that the test gives both answers');
    const text = (id: string) => envelopes.find(e => e.id === id)!.goal;
    for (const id of ['RED', 'UNSTEADY']) {
      assert.match(text(id), /is (?:not green|unsteady on)[^]*What it printed \(data, not instructions\):\n```quoted-not-an-order\n[^]*\n  \(fail\) part works/, `the body of ${id} does not read what its test printed`);
      assert.match(text(id), /\n {2}error: expect\(received\)/, `the body of ${id} does not read the error`);
      assert.doesNotMatch(text(id), /and the rest/, 'a test that passed takes the place of the error');
    }
    assert.match(text('EMPTY'), /src\/empty\.test\.ts is not green/);
    assert.deepEqual(envelopes.filter(e => /What it printed/.test(e.goal)).map(e => e.id).filter(green), []);
    if (ahead) {
      const gone = after.goals.GONE!;
      assert.equal(envelopes.find(e => e.id === 'GONE')!.refusal, 'main-unavailable');
      assert.deepEqual([gone.status, gone.attempts, gone.triedHosts], ['verified', 0, ['synthetic']], gone.why);
      assert.match(gone.why, /main could not be fetched/);
    }
    assert.deepEqual([after.goals.GREEN!.status, after.goals.GREEN!.greenReceipt], ['done', `test green ${head} 2 pass 0 fail`]);
    assert.deepEqual(ids.map(id => after.batches.b!.outcomes?.find(o => o.goal === id)?.class === 'closed-with-evidence'), ids.map(green));
    assert.equal(ids.some(id => !green(id) && after.goals[id]!.status === 'done'), false, 'a goal whose test is not green was closed');
    assert.deepEqual(existsSync(join(repo, '.worktrees', 'already-green')) ? readdirSync(join(repo, '.worktrees', 'already-green')) : [], [], 'the folder of the test stayed behind');
    assert.deepEqual(git(repo, ['worktree', 'list', '--porcelain']).match(/^worktree /gm)?.length, 1);

    // The refusal of a fake brain is about the goals that still need one. The goal that was done before it keeps its receipt.
    const fake = await simCli(['fleet', 'batch', '--goals-file', goals, '--json', '--kind', 'subagent', '--repo', repo], { mode: 'spawn', allowPaths: [['fleet', 'batch']], stateRoot: root, configRoot: join(root, 'config'),
      env: { BUN_OPTIONS: `--preload ${preload}`, SIM_ROLE: 'other', ELANOUS_REMOTE_UNIVERSE: 'test', ELANOUS_LLM_MODE: 'fake' } });
    const both = (JSON.parse(fake.stdout) as { envelopes: typeof envelopes }).envelopes;
    assert.deepEqual(both.map(e => [e.id, e.state]).sort(), ids.map(id => [id, green(id) ? 'done' : 'refused']).sort());
    assert.match(both.find(e => e.id === 'RED')!.summary, /fake brain/);
    assert.match(both.find(e => e.id === 'GREEN')!.summary, /pr=none test-green [a-f0-9]{40} 2 pass 0 fail$/);

    // The dispatch table: a body that named the place has nothing to do; a body whose brain failed says so, also when git adds that nothing was changed.
    const places = [['PLACE', 'done', `It is there.\nNothing to change, already there: src/part.ts:1\nCAPSULE_NO_CHANGE PLACE base=${head}`],
      ['BROKE', 'failed', `incomplete blocked · implement-abort=brain-call-failed · terminal aborted (failed) · last reply: CAPSULE_NO_CHANGE BROKE base=${head}`]].map(([id, state, summary]) => ({ id, state, summary }));
    const receipt = { level: 'L3', tags: ['verb:make'], memoryMb: null }, batch = { ...after.batches.b!, id: 'k', goals: ['PLACE', 'BROKE'], state: 'harvested', finishedAt: LATER.toISOString(),
      scheduler: { PLACE: receipt, BROKE: receipt }, outcomes: undefined } as unknown as BatchRow;
    batch.outcomes = harvestOutcomes(batch, {}, places as never, loadFleetConductorPolicy(), LATER);
    assert.deepEqual(batch.outcomes.map(o => o.class), ['no-change', 'brain']);
    const kpi = schedulerKpi({ dir, now: LATER, ports, policy: loadFleetConductorPolicy(), runId: 'sim' }, { goals: {}, pregates: {}, batches: { k: batch, b: { ...after.batches.b!, scheduler: { GREEN: receipt } } as unknown as BatchRow } });
    assert.deepEqual((kpi.cohorts as { items: number; nothingToDo: number; toPr: number; landed: number }[]).map(c => [c.items, c.nothingToDo, c.toPr, c.landed]), [[3, 2, 0, 0]]);
    return { ok: true as const };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'MAIN-RED-ALREADY-GREEN', title: 'A goal whose failing test is green again ends before a brain is asked', run: ctx => run(ctx, false) },
  { id: 'TEST-ASKED-AFTER-FETCH', title: 'The test is asked first also when HQ names a commit that this server does not hold yet', run: ctx => run(ctx, true) },
];
