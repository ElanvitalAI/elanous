// ONE-ROW-CHANGES — 12-24 14:00 to 14:48 KST: GitHub was asked for the whole list of 1,290 open pull requests 149 times. A landing that met a refresh, one
// new head or one draft took the shared file away from everybody. A list takes 44 to 80 seconds, and the train stood still while it asked.
// Real: the shared list, its two files, its locks and the shipped policy. Synthetic: GitHub's answer, the clock, and what is done to a PR while it answers.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from '../../../kit/gh-governor/index.js';
import { invalidateOpenPrSnapshot, readOpenPrSnapshot, readOpenPrSnapshotFile, snapshotPath, type SnapshotDeps } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const TARGET = { slug: 'sim/one-row' }, sha = (n: number) => String(n).repeat(40).slice(0, 40);
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-ROW-CHANGES', title: 'A PR that lands, moves its head or becomes a draft changes its own row; the list stays for all, also while it is asked for again',
  async run(ctx) {
    const root = join(ctx.universeRoot, `one-row-${ctx.seed}`), path = snapshotPath(root, TARGET); mkdirSync(root, { recursive: true });
    let now = Date.parse('2026-12-24T05:00:00Z'), asked = 0, meanwhile = () => {};
    let github = [101, 102, 103, 104, 105].map(number => ({ number, headRefOid: sha(number), headRefName: `b${number}`, baseRefName: 'main', isDraft: false, state: 'OPEN', title: `PR ${number}`, body: '', labels: [], files: [{ path: `src/f${number}.ts` }] }));
    const deps: SnapshotDeps = { stateRoot: root, now: () => now, sleep: () => {}, policy: parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(resolve(import.meta.dir, '../../../..')), 'utf8')),
      git: () => ({ status: 1, stdout: '', stderr: 'none' }),
      run: args => { if (args[0] !== 'pr') return { ok: false, exitCode: 1, stdout: '', stderr: 'none' }; asked++; const stdout = JSON.stringify(github); now += 1_000; meanwhile(); now += 60_000; return { ok: true, exitCode: 0, stdout, stderr: '' }; } };
    const change = (opts: Parameters<typeof invalidateOpenPrSnapshot>[2]) => invalidateOpenPrSnapshot(root, TARGET, opts, now);
    const read = () => { const before = asked, r = readOpenPrSnapshot(TARGET, deps); return { prs: r.prs.map(p => p.number).join(), calls: asked - before, row: (n: number) => r.prs.find(p => p.number === n) }; };
    try {
      // 101 lands while GitHub answers with a list that still has it.
      meanwhile = () => change({ leftPr: 101 });
      assert.equal(read().prs, '102,103,104,105'); assert.equal(read().calls, 0);
      meanwhile = () => {}; github = github.filter(p => p.number !== 101);
      // 102 lands while another process holds the lock of the refresh: nobody else loses the list.
      const lock = `${path}.lock`, was = readOpenPrSnapshotFile(root, TARGET)!; writeFileSync(lock, `${process.pid} ${now}`);
      change({ leftPr: 102 }); assert.deepEqual([read().prs, read().calls, existsSync(lock)], ['103,104,105', 0, true]);
      const after = readOpenPrSnapshotFile(root, TARGET)!; assert.deepEqual([after.fetchedAt, after.askedAt], [was.fetchedAt, was.askedAt]);
      // a draft, another base, and a pushed head with its files
      change({ changed: { pr: 103, draft: true } }); change({ changed: { pr: 104, base: 'b105' } }); change({ changed: { pr: 105, head: sha(205), files: ['src/new.ts'] } });
      const one = read(); assert.deepEqual([one.calls, one.row(103)?.isDraft, one.row(104)?.baseRefName, one.row(105)?.headRefOid, one.row(105)?.files.map(f => f.path)], [0, true, 'b105', sha(205), ['src/new.ts']]);
      // The next list was asked for before a push: the row has the pushed head. A head newer than that push stays.
      now += 120_000; rmSync(lock); github = github.filter(p => p.number !== 102).map(p => (p.number === 105 ? { ...p, headRefOid: sha(205) } : p.number === 104 ? { ...p, headRefOid: sha(304) } : p));
      meanwhile = () => { change({ changed: { pr: 105, head: sha(305), files: ['src/third.ts'] } }); change({ changed: { pr: 104, head: sha(204), files: [] } }); };
      const two = read(); assert.deepEqual([two.calls, two.row(105)?.headRefOid, two.row(104)?.headRefOid], [1, sha(305), sha(304)]); meanwhile = () => {};
      // A head whose files nobody read, and an unknown change: the list is asked for again, as before.
      change({ changed: { pr: 105, head: sha(405) } }); assert.equal(existsSync(path), false); assert.equal(read().calls, 1);
      change(undefined); assert.equal(existsSync(path), false);
      ctx.recorder.event('one-row', { asked });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e).slice(0, 700)); }
  },
}];
