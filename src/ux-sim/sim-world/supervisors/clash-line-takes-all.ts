import assert from 'node:assert/strict';
import { conductorPart } from '../../../kit/run-table/index.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { focusedHere, loadRepairPolicy, selectTargets } from '../../../kit/smart-merge/repair-lane.js';
import { queueHeadMoves } from '../../../land-graph/smart-merge/head-move.js';
import { TrainWorld } from './train-desk.js';
import { TYPE_CHECKER } from '../../../land-graph/smart-merge/tests-here.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ENTRY = resolve(import.meta.dir, '../../../land-graph/smart-merge/head-move-remote.ts');
const DAY = 86_400_000; // not-policy: one day of fixture time

/** One clash of a branch with main, solved by the shipped entry on a server whose home knows the relay at `port`. */
export function clashSolver(state: string, port: number, worlds: GitWorld[]) {
  return async (n: number, base: Record<string, string>, own: Record<string, string>, mains: Record<string, string>) => {
    const w = new GitWorld(base); worlds.push(w);
    const at = w.a(['rev-parse', 'HEAD']), head = w.onBranch('feature', own, 'author', at), main = w.onMain(mains);
    w.l(['fetch', '-q', 'origin', 'main', 'feature']);
    const home = join(state, `home-${n}`); mkdirSync(join(home, '.elanous', 'brain-relay'), { recursive: true }); mkdirSync(join(home, '.cache'), { recursive: true });
    writeFileSync(join(home, '.cache', 'elanous_brain_relay_token'), 'key', { mode: 0o600 }); // not-policy: owner-only file
    writeFileSync(join(home, '.elanous', 'brain-relay', 'url'), `http://127.0.0.1:${port}\n`);
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^ELANOUS_(?:BRAIN_RELAY|KEEP_ENV_KEYS|KEY_CACHE_DIR|STATE_DIR|CONFIG_DIR|HOME)/.test(k)));
    mkdirSync(dirname(join(w.land, TYPE_CHECKER)), { recursive: true }); writeFileSync(join(w.land, TYPE_CHECKER), 'process.exit(0);\n'); // a checker that finds nothing
    const child = Bun.spawn([process.execPath, ENTRY, JSON.stringify({ pr: { number: n, head, headRef: 'feature', body: '' }, main, green: false })], { cwd: w.land, env: { ...env, HOME: home }, stdout: 'pipe', stderr: 'pipe' });
    const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const line = stdout.trim().split('\n').reverse().find(l => l.startsWith('{')); assert.ok(line, stderr.slice(-600)); // not-policy: length of a failure text
    return JSON.parse(line) as { result?: { outcome: string; detail?: string }; receipt?: { mainPatch: string; resolutions: { path: string; type: string }[] } };
  };
}

/** The line of clashing pull requests moves by itself: a refused answer is asked again with the lines it lost, settled files need no
 *  brain, a PR a fleet repair holds is left alone, one head is not asked about for ever, and a check without packages is not a red. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-LINE-TAKES-ALL', title: 'A clash is asked again with the lines the answer lost, and one head is not asked about for ever',
  async run(ctx) {
    const world = new TrainWorld(() => ({ end: 'die', mins: 1 })); // not-policy: synthetic runner is never launched
    const state = join(ctx.universeRoot, `line-${ctx.seed}`), asked: string[] = [], worlds: GitWorld[] = [];
    const relay = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) { // not-policy: any free port
      const raw = await req.text(), told = /lost 1 added line\(s\): alpha author beta/u.test(raw);
      const { backend } = JSON.parse(raw) as { backend: string };
      if (/Reply with one line: KEPT, or LOST/u.test(raw)) return new Response([{ admitted: { backend } }, { event: { type: 'text', delta: 'KEPT' } }, { done: true }].map(f => JSON.stringify(f)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } }); // the second reading
      asked.push(told ? `${backend} told` : backend);
      // CLASH-REMOVED-LINE-REWRITTEN: the branch's longer list stays until the brain hears that main took the list out
      if (/fixed list of names/u.test(raw)) { const heard = /keeps a rewritten form/u.test(raw); asked[asked.length - 1] = heard ? `${backend} heard` : backend; return new Response([{ admitted: { backend } }, { event: { type: 'text', delta: heard ? 'read every name from the table\n' : 'fixed list of names one two three\nread every name from the table\n' } }, { done: true }].map(f => JSON.stringify(f)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } }); }
      const text = told ? 'alpha author main fix beta\n' : 'alpha main fix, reworded beta\n';   // loses the pull request's word until it hears which one
      return new Response([{ admitted: { backend } }, { event: { type: 'text', delta: text } }, { done: true }].map(f => JSON.stringify(f)).join('\n') + '\n', { headers: { 'content-type': 'application/x-ndjson' } });
    } });
    const solve = clashSolver(state, relay.port!, worlds);
    try {
      mkdirSync(state, { recursive: true });
      const words = await solve(1, { 'story.txt': 'alpha beta\n' }, { 'story.txt': 'alpha author beta\n' }, { 'story.txt': 'alpha main fix beta\n' });
      assert.equal(words.result?.outcome, 'merged', JSON.stringify(words.result));
      assert.deepEqual(asked.splice(0), ['agy', 'codex told'], 'the next brain hears the line that was lost');
      assert.match(words.receipt!.mainPatch, /^\+alpha author main fix beta$/mu);

      // CLASH-WORD-MERGE: each side changed other words of one line — nobody is asked; a file about secrets still goes to a brain
      const apart = await solve(21, { 'story.txt': 'alpha beta gamma\n' }, { 'story.txt': 'alpha author beta gamma\n' }, { 'story.txt': 'alpha beta gamma main fix\n' }); // Source: #56817 fixture PR number
      assert.equal(apart.result?.outcome, 'merged', JSON.stringify(apart.result));
      assert.deepEqual([asked.splice(0), apart.receipt!.resolutions.map(r => r.type)], [[], ['known:words']]);
      assert.match(apart.receipt!.mainPatch, /^\+alpha author beta gamma main fix$/mu);

      const gone = await solve(22, { 'list.txt': 'fixed list of names one two\n' }, { 'list.txt': 'fixed list of names one two three\n', 'own.txt': 'mine\n' }, { 'list.txt': 'read every name from the table\n' }); // Source: #52011 the shape of that clash
      const heard = asked.splice(0);
      assert.ok(heard.length > 1 && heard[0] === 'agy' && heard.at(-1)!.endsWith(' heard'), `the brain hears that main took the line out: ${heard}`);
      assert.doesNotMatch(gone.receipt?.mainPatch ?? '', /^\+fixed list of names/mu, JSON.stringify(gone.result));

      const json = (version: string, extra = {}) => `${JSON.stringify({ version, ...extra }, null, 2)}\n`; // not-policy: JSON indent
      const log = 'loop-logs/tick.log';
      const release = await solve(2, { 'server.json': json('1.0.0'), [log]: 'one\n' }, { 'server.json': json('2.7.3', { mine: true }), [log]: 'one of the branch\n' }, { 'server.json': json('1.0.9'), [log]: 'one of main\n' }); // not-policy: fixture PR number
      assert.equal(release.result?.outcome, 'merged', JSON.stringify(release.result));
      assert.deepEqual(asked, [], 'the version of the release is the one of main: no brain is asked');
      assert.match(release.receipt!.mainPatch, /^\+ +"mine": true$/mu);
      assert.doesNotMatch(release.receipt!.mainPatch, /2\.7\.3|tick\.log/u);

      // one pull request, one repair: the run table of the conductor names #3
      const root = join(state, 'hq'), runs = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(runs, { recursive: true }); mkdirSync(join(root, 'nexus'), { recursive: true });
      writeFileSync(join(root, 'nexus', 'cell-writer-leases.jsonl'), '');
      const table = (goals: string[], at = world.now, step = 'working') => writeFileSync(join(runs, 'runs.json'), JSON.stringify({ at: new Date(at).toISOString(), runs: goals.map(goal => ({ goal, batch: 'fc-1', step })) }));
      const p = world.addPr(3, { headRef: 'feature', headMove: 'CONFLICTING' }), main = 'a'.repeat(40), sent: number[] = []; // not-policy: fixture PR number and commit
      const tick = (now: number) => queueHeadMoves(root, [p], now, new Set(), () => false, x => { sent.push(x.number); return 'job'; }, main);
      table(['LAND-REPAIR-3', 'SOME-CELL']);
      tick(world.now); assert.deepEqual(sent, [], 'the head-move road leaves it to the fleet');
      const policy = loadRepairPolicy(); assert.ok(policy);
      const landRows = [1, 2, 3].map(() => ({ at: new Date(world.now).toISOString(), pr: 3, head: p.head, event: 'refused', cls: 'merge-conflict' })); // not-policy: more refusals than the threshold
      const lane = () => selectTargets({ prs: [{ number: 3, head: p.head, branch: 'feature' }], landRows: landRows as never, triage: [], repairRows: [], behind: () => 1, policy, nowMs: world.now, stateRoot: root });
      assert.deepEqual([lane().targets.length, lane().fleetClaimed.map(c => c.seat)], [0, ['fleet:fc-1']], 'the repair lane too');
      table(['LAND-REPAIR-3'], world.now - DAY);
      assert.equal(lane().targets.length, 1, 'a table nobody writes any more holds no pull request');
      // the conductor's own page of its ledger: only a batch that is out is a run
      for (const [batch, lanes] of [['placed', 0], ['harvested', 1], ['refused', 1], ['lost', 1]] as const) {
        const page = conductorPart({ goals: { 'LAND-REPAIR-3': { id: 'LAND-REPAIR-3', kind: 'repair', status: batch, at: new Date(world.now).toISOString(), attempts: 1, batch: 'fc-1' } },
          batches: { 'fc-1': { id: 'fc-1', host: 'fixture-a', goals: ['LAND-REPAIR-3'], at: new Date(world.now).toISOString(), state: batch } } }, new Date(world.now), { endedMs: DAY, walksMs: DAY });
        writeFileSync(join(runs, 'runs.json'), JSON.stringify({ ...page, at: new Date(world.now).toISOString() }));
        assert.equal(lane().targets.length, lanes, `a ${batch} repair`);
      }
      table(['LAND-REPAIR-3'], world.now, 'ended');
      assert.equal(lane().targets.length, 1, 'nor does a repair whose body is gone');
      table(['SOME-CELL']);
      assert.equal(lane().targets.length, 1, 'the run ended: the pull request is free again');

      // two refusals of one head end its turn
      const moves = join(root, 'land-graph', 'head-moves.jsonl'); let now = world.now;
      const last = () => JSON.parse(readFileSync(moves, 'utf8').trim().split('\n').at(-1)!) as { event: string; why?: string };
      for (let i = 0; i < 5; i++) { // not-policy: more ticks than tries
        tick(now);
        const row = last();
        if (row.event === 'submitted') writeFileSync(moves, `${readFileSync(moves, 'utf8')}${JSON.stringify({ ...row, event: 'retry', why: 'revert-guard', at: now })}\n`);
        now += DAY;
      }
      assert.deepEqual(sent, [3, 3]); // not-policy: the shipped number of tries
      assert.equal(last().event, 'clash');
      assert.match(last().why ?? '', /given up after 2 tries: revert-guard/u);
      // CLASH-LIMIT-IS-NOT-A-TRY: one of the two had lost a brain to its plan's limit, so the head comes back and has one try left
      let marked = false;
      writeFileSync(moves, readFileSync(moves, 'utf8').split('\n').map(l => { if (marked || !l.includes('"retry"')) return l; marked = true; return JSON.stringify({ ...JSON.parse(l), said: 'LLM could not resolve: src/a.ts (door=brain relay payer-at-cap: payer agy is at its cap · hard=not-kept)' }); }).join('\n'));
      for (let i = 0; i < 4; i++) { tick(now); const row = last(); if (row.event === 'submitted') writeFileSync(moves, `${readFileSync(moves, 'utf8')}${JSON.stringify({ ...row, event: 'retry', why: 'revert-guard', at: now })}\n`); now += DAY; } // not-policy: more ticks than tries
      assert.deepEqual([sent.length, last().event], [3, 'clash'], 'one more try, then its turn is over'); // not-policy: the shipped tries and the one given back

      // the tests of a repair borrow the packages of this checkout and give them back
      const repo = join(state, 'repo'), wt = join(state, 'wt'); mkdirSync(join(repo, 'node_modules', 'lent'), { recursive: true }); mkdirSync(wt, { recursive: true });
      writeFileSync(join(repo, 'node_modules', 'lent', 'package.json'), '{"name":"lent","main":"i.js"}'); writeFileSync(join(repo, 'node_modules', 'lent', 'i.js'), 'exports.n = 1;\n');
      writeFileSync(join(wt, 'a.test.ts'), "import { test, expect } from 'bun:test';\nimport { n } from 'lent';\ntest('n', () => expect(n).toBe(1));\n");
      const exec = (argv: readonly string[], cwd: string) => { const r = spawnSync(process.execPath, argv.slice(1), { cwd, encoding: 'utf8', timeout: 120_000 }); return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` }; }; // not-policy: fixture time limit
      const good = focusedHere(repo, exec)(wt, ['./a.test.ts'], main); assert.ok(good.ok, good.why);
      assert.ok(!existsSync(join(wt, 'node_modules')), 'nothing is left for the next «add everything»');
      const bare = focusedHere(join(state, 'elsewhere'), exec)(wt, ['./a.test.ts'], main);
      assert.deepEqual([bare.ok, bare.transient], [false, true], 'a package that is not there measured nothing');
      ctx.recorder.event('clash-line-takes-all', { askedAgain: 1, settled: 1, left: 1, ended: 1 });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally { relay.stop(true); world.cleanup(); for (const w of worlds) w.dispose(); }
  },
}];
