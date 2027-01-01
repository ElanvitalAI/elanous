// CAUSE-ELSEWHERE-179DDB8E77 — exercise the live focused-check policy against a fake remote host.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { Database } from 'bun:sqlite';
import { mock } from 'bun:test';
import { kitKnownPatterns, liveBoundaries, loadSmartMergeGraphPolicy } from '../../../land-graph/smart-merge/live.js';
import { runSmartMergeGraph } from '../../../land-graph/smart-merge/body.js';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import { resetOpsValuesMemo } from '../../../kit/ops-values/reader.js';
import * as remote from '../../../self-implement/gate-remote.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-179DDB8E77',
  title: 'Focused checks honor the refresh limit and resume safely',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, 'example.test.ts'), '');
    const policy = loadSmartMergeGraphPolicy();
    const options = { repo, stateRoot: ctx.universeRoot, focusedHosts: [], by: 'sim', resolvePr: async (pr: number) => ({ ok: false as const, pr, why: 'not used by this scene' }) };
    const input = { worktree: repo, pr: 1, commit: 'a'.repeat(40), main: 'f'.repeat(40), files: ['example.test.ts'] };
    const on = { ...policy, verify: { ...policy.verify, typecheck: 'off', focusedTests: 'on' } };
    const result = await liveBoundaries(options, on).checks(input);
    if (result.verdict !== 'unmeasured' || !result.detail.includes('focused 1 test file(s): unmeasured')) {
      return { ok: false, diff: `E1 no host must remain unmeasured: ${JSON.stringify(result)}` };
    }
    const off = { ...on, verify: { ...on.verify, focusedTests: 'off' } };
    const skipped = await liveBoundaries(options, off).checks(input);
    if (skipped.verdict !== 'green' || skipped.detail !== 'no code / test files to check') {
      return { ok: false, diff: `E1 disabled checks changed: ${JSON.stringify(skipped)}` };
    }
    const store = OpsValueStore.open(ctx.universeRoot)!;
    const calls: string[][] = [];
    const heads: string[] = [];
    let failure = false;
    const remotePath = join(import.meta.dir, '../../../self-implement/gate-remote.js');
    mock.module(remotePath, () => ({ ...remote, runOnRemote: (o: { argv: string[]; commit: string }) => {
      heads.push(o.commit);
      calls.push(o.argv.slice(2));
      return { kind: 'ran', rc: failure && o.argv.includes('c.test.ts') ? 1 : 0, stdout: Buffer.from(''), stderr: Buffer.from('') };
    } }));
    try {
      for (const name of ['a.test.ts', 'b.test.ts', 'c.test.ts']) writeFileSync(join(repo, name), '');
      const run = async (value: number, commit = 'a'.repeat(40)) => {
        store.set('main-red.yaml#lane_tests_per_refresh', value, 'sim', 'scene', null, new Date().toISOString());
        resetOpsValuesMemo();
        calls.length = 0;
        // A new boundary models a later invocation, not an in-memory cursor.
        const active = liveBoundaries({ ...options, focusedHosts: ['fake-host'] }, on);
        const check = await active.checks({ ...input, commit, files: ['a.test.ts', 'b.test.ts', 'c.test.ts'] });
        return { check, calls: calls.map(row => [...row]) };
      };
      const one = await run(1);
      if (one.check.verdict !== 'unmeasured' || JSON.stringify(one.calls) !== JSON.stringify([['a.test.ts']])) {
        return { ok: false, diff: `C1 configured one: ${JSON.stringify(one)}` };
      }
      const resumed = await run(1);
      if (resumed.check.verdict !== 'unmeasured' || JSON.stringify(resumed.calls) !== JSON.stringify([['b.test.ts']])) {
        return { ok: false, diff: `E1 resume after restart: ${JSON.stringify(resumed)}` };
      }
      const completed = await run(1);
      if (completed.check.verdict !== 'green' || JSON.stringify(completed.calls) !== JSON.stringify([['c.test.ts']])) {
        return { ok: false, diff: `E1 completed across refreshes: ${JSON.stringify(completed)}` };
      }
      const restarted = await run(1);
      if (JSON.stringify(restarted.calls) !== JSON.stringify([['a.test.ts']])) return { ok: false, diff: `E1 a completed check starts fresh: ${JSON.stringify(restarted)}` };
      const dbName = createHash('sha256').update(JSON.stringify([resolve(repo), input.pr])).digest('hex');
      const db = new Database(join(ctx.universeRoot, 'land-graph', 'focused-progress', `${dbName}.sqlite`));
      try {
        db.run('BEGIN IMMEDIATE');
        db.run('UPDATE progress SET completed = 2');
        const locked = await run(1);
        if (locked.check.verdict !== 'unmeasured' || locked.calls.length !== 0) return { ok: false, diff: `E1 locked progress must not run: ${JSON.stringify(locked)}` };
        db.run('ROLLBACK');
        const afterCut = await run(1);
        if (JSON.stringify(afterCut.calls) !== JSON.stringify([['b.test.ts']])) return { ok: false, diff: `E1 aborted update must not advance: ${JSON.stringify(afterCut)}` };
        db.run('UPDATE progress SET started = 0');
        const expired = await run(1);
        if (JSON.stringify(expired.calls) !== JSON.stringify([['a.test.ts']])) return { ok: false, diff: `E1 expired progress must restart: ${JSON.stringify(expired)}` };
      } finally { db.close(); }
      const badRoot = liveBoundaries({ ...options, stateRoot: join(repo, 'example.test.ts'), focusedHosts: ['fake-host'] }, on);
      const unreadable = await badRoot.checks(input);
      if (unreadable.verdict !== 'unmeasured') return { ok: false, diff: `E1 unreadable progress must not pass: ${JSON.stringify(unreadable)}` };
      const two = await run(2, 'b'.repeat(40));
      if (two.check.verdict !== 'unmeasured' || JSON.stringify(two.calls) !== JSON.stringify([['a.test.ts', 'b.test.ts']])) {
        return { ok: false, diff: `U1 configured two: ${JSON.stringify(two)}` };
      }
      const changed = await run(2, 'c'.repeat(40));
      if (changed.check.verdict !== 'unmeasured' || JSON.stringify(changed.calls) !== JSON.stringify([['a.test.ts', 'b.test.ts']])) {
        return { ok: false, diff: `E1 changed commit must start again: ${JSON.stringify(changed)}` };
      }
      const all = await run(3, 'd'.repeat(40));
      if (all.check.verdict !== 'green' || JSON.stringify(all.calls) !== JSON.stringify([['a.test.ts', 'b.test.ts', 'c.test.ts']])) {
        return { ok: false, diff: `E1 complete check must be green: ${JSON.stringify(all)}` };
      }
      failure = true;
      const red = await run(3, 'e'.repeat(40));
      if (red.check.verdict !== 'red' || JSON.stringify(red.calls) !== JSON.stringify([['a.test.ts', 'b.test.ts', 'c.test.ts']])) {
        return { ok: false, diff: `E1 failing check must be red: ${JSON.stringify(red)}` };
      }
      // Two independent processes contend for one progress row, not two in-memory cursors.
      const concurrentRoot = join(ctx.universeRoot, 'concurrent'); mkdirSync(concurrentRoot, { recursive: true });
      const concurrentStore = OpsValueStore.open(concurrentRoot)!;
      concurrentStore.set('main-red.yaml#lane_tests_per_refresh', 1, 'sim', 'scene', null, new Date().toISOString()); concurrentStore.close();
      const worker = join(import.meta.dir, 'focused-check-worker.ts');
      const children = ['one', 'two'].map(id => Bun.spawn(['bun', worker, concurrentRoot, repo, id], { stdout: 'pipe', stderr: 'pipe' }));
      // source: 내부 문서 `SIMKIT` — bounded worker startup barrier.
      const deadline = Date.now() + 15_000;
      while (!['one', 'two'].every(id => existsSync(join(concurrentRoot, `ready-${id}`)))) {
        if (Date.now() >= deadline) { for (const child of children) child.kill(); return { ok: false, diff: 'E1 worker barrier timed out' }; }
        // Wait for both processes to reach their barrier; source: 내부 문서 `SIMKIT`.
        await Bun.sleep(10);
      }
      writeFileSync(join(concurrentRoot, 'start'), 'start');
      const childResults = await Promise.all(children.map(async child => ({ code: await child.exited, stdout: await new Response(child.stdout).text(), stderr: await new Response(child.stderr).text() })));
      const concurrentCalls = existsSync(join(concurrentRoot, 'calls')) ? readFileSync(join(concurrentRoot, 'calls'), 'utf8').trim().split('\n') : [];
      if (childResults.some(result => result.code !== 0) || concurrentCalls[0] !== 'a.test.ts' || new Set(concurrentCalls).size !== concurrentCalls.length) {
        return { ok: false, diff: `E1 concurrent refresh duplicated or failed: ${JSON.stringify({ childResults, concurrentCalls })}` };
      }
      // Real entry: each refresh recreates a synthetic merge at a different clock time.
      failure = false;
      store.set('main-red.yaml#lane_tests_per_refresh', 1, 'sim', 'scene', null, new Date().toISOString());
      resetOpsValuesMemo();
      const world = new GitWorld({ 'base.txt': 'base\n' }, ctx.universeRoot);
      const authorDate = process.env.GIT_AUTHOR_DATE, committerDate = process.env.GIT_COMMITTER_DATE;
      try {
        const base = world.a(['rev-parse', 'HEAD']);
        const head = world.onBranch('feature', { 'a.test.ts': '', 'b.test.ts': '', 'c.test.ts': '' }, 'tests', base);
        world.onMain({ 'main.txt': 'main advances\n' });
        const graphRoot = join(ctx.universeRoot, 'graph');
        const b = liveBoundaries({ repo: world.land, stateRoot: ctx.universeRoot, focusedHosts: ['fake-host'], by: 'sim',
          resolvePr: async pr => ({ ok: true, pr, head, branch: 'feature', body: '' }) }, on);
        b.card = () => {}; b.lesson = () => {};
        const env = { repo: world.land, remote: 'origin', mainBranch: 'main', landDir: join(graphRoot, 'land-graph'), ...kitKnownPatterns(), expectedHead: head, pushToPr: false };
        calls.length = 0; heads.length = 0;
        const results = [];
        for (const date of ['2001-01-01T00:00:00Z', '2001-01-02T00:00:00Z', '2001-01-03T00:00:00Z']) {
          process.env.GIT_AUTHOR_DATE = date; process.env.GIT_COMMITTER_DATE = date;
          results.push(await runSmartMergeGraph(23, env, b, on, { root: graphRoot }));
          if (results.length === 1 && heads[0]) {
            const main = world.l(['rev-parse', 'origin/main']);
            const otherTree = world.l(['rev-parse', `${head}^{tree}`]);
            const other = world.l(['-c', 'user.name=land-graph', '-c', 'user.email=land-graph@elanous.local', 'commit-tree', otherTree,
              '-p', head, '-p', main, '-m', 'Merge main into #23 (smart-merge-graph)']);
            if (b.resumeFocusedCommit?.({ worktree: world.land, pr: 23, commit: other, main }) !== null ||
                b.resumeFocusedCommit?.({ worktree: world.land, pr: 23, commit: other, main: head }) !== null) {
              return { ok: false, diff: 'E1 a changed tree or base must not reuse another commit' };
            }
          }
        }
        if (JSON.stringify(calls) !== JSON.stringify([['a.test.ts'], ['b.test.ts'], ['c.test.ts']]) ||
            heads.length !== 3 || !heads.every(h => h === heads[0]) || results[0]?.cls !== 'checks-unmeasured' ||
            results[1]?.cls !== 'checks-unmeasured' || results[2]?.outcome !== 'merged') {
          return { ok: false, diff: `U1 graph must resume and finish one immutable merge: ${JSON.stringify({ calls, heads, results })}` };
        }
      } finally {
        if (authorDate === undefined) delete process.env.GIT_AUTHOR_DATE; else process.env.GIT_AUTHOR_DATE = authorDate;
        if (committerDate === undefined) delete process.env.GIT_COMMITTER_DATE; else process.env.GIT_COMMITTER_DATE = committerDate;
        world.dispose();
      }
      return { ok: true };
    } finally {
      store.close();
      resetOpsValuesMemo();
      mock.module(remotePath, () => ({ ...remote }));
    }
  },
}];
