// WAITING-RED-IS-ASKED: a red test of main that one server saw is asked of a second one, behind the check of a pull request.
// Real: the reports, the known tests, the desk's queue and its order, the check program on real commits. Synthetic: the servers and the clock.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { cheapResult, cheapScript } from '../../../kit/gate-desk/cheap-check.js';
import { dispatchOnce, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { secondServerTick } from '../../../land-graph/train/known-red-second.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { reportTests } from '../../../land-graph/train/known-tests.js';
import { failures } from '../../../kit/failure-inbox/index.js';

export const START = Date.parse('2026-12-29T09:00:00Z'), RED = 'src/red.test.ts > sums > is three', GREEN = 'src/green.test.ts > is two', GONE = 'src/green.test.ts > was here once';

export function secondServerWorld() {
  const root = mkdtempSync(join(tmpdir(), 'second-server-')), repo = join(root, 'repo');
  const git = (...a: string[]) => { const r = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: repo }); if (r.exitCode) throw Error(r.stderr.toString()); return r.stdout.toString().trim(); };
  const put = (path: string, text: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
  mkdirSync(repo); git('init', '-qb', 'main');
  put('src/red.test.ts', "import { describe, expect, test } from 'bun:test';\ndescribe('sums', () => { test('is three', () => { expect(2).toBe(3); }); test('is two', () => { expect(2).toBe(2); }); });\n");
  put('src/green.test.ts', "import { expect, test } from 'bun:test';\ntest('is two', () => { expect(2).toBe(2); });\n");
  git('add', '.'); git('commit', '-qm', 'base');
  const land = (n: number) => { put('docs/a.md', `${n}\n`); git('add', '.'); git('commit', '-qm', `Something small (#${n})`); git('update-ref', 'refs/remotes/origin/main', 'HEAD'); };
  land(1); land(2); land(3);
  const store = liveDeskStore(root), at = (min: number) => new Date(START + min * 60_000), sees = gitAt(repo); // not-policy: a made-up clock
  return { root, git, land, store, at,
    seen: (min: number, names: string[], host = 'server-a') => reportTests(root, 'pregate:one', at(min), names, undefined, undefined, host, git('rev-parse', 'HEAD')),
    tick: async (min: number) => { await knownTestTick(root, at(min), undefined, sees); return secondServerTick(root, at(min), sees, store)!; },
    job: () => store.list('cheap-check-').filter(j => j.by === 'known-red').sort((a, b) => b.queuedAt.localeCompare(a.queuedAt))[0]!,
    rows: () => (JSON.parse(readFileSync(join(root, 'land-graph', 'known-tests.json'), 'utf8')) as { rows: { testId: string; closed?: string; waits?: string; greens?: unknown[] }[] }).rows,
    /** The real check program on the real commits, as the desk's server runs it. */
    run(host: string) {
      const job = this.job(), { head, main } = job.params;
      git('update-ref', 'refs/remotes/origin/main', main!); git('checkout', '-q', '--detach', head!);
      const r = Bun.spawnSync(['bun', '-e', cheapScript(job.params, { tests: ['src/always.test.ts'], timeoutSec: 60, perTestTimeoutSec: 60 })], { cwd: repo });
      git('checkout', '-q', 'main'); git('update-ref', 'refs/remotes/origin/main', 'main');
      const out = cheapResult(job, r.exitCode, r.stdout.toString(), r.stderr.toString()) as { rc: number | null; receipt?: object; why?: string }, receiptPath = join(root, `receipt-${host}.json`);
      if (out.rc !== 0) throw Error(out.why ?? r.stderr.toString().slice(-400));
      writeFileSync(receiptPath, JSON.stringify({ key: job.key, attempt: job.attempt, rc: out.rc, ...out.receipt }));
      store.write({ ...job, status: 'done', host, endedAt: new Date().toISOString(), result: { rc: out.rc, receiptPath } } as never);
    },
    lost(host?: string) { store.write({ ...this.job(), status: 'failed', ...(host ? { host } : {}), endedAt: new Date().toISOString(), result: { rc: null, why: 'infra' } } as never); },
    end: () => rmSync(root, { recursive: true, force: true }) };
}


export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WAITING-RED-IS-ASKED', title: 'A red test of main that one server saw is asked of a second one, after the checks of pull requests',
  async run(ctx) {
    const w = secondServerWorld();
    try {
      w.seen(0, [RED, GREEN, GONE]);
      const first = await w.tick(1), job = w.job(), before = failures(w.root).length;
      const pr = submit(w.store, loadJobKinds(), { kind: 'cheap-check', by: 'TRAIN-MANAGER', params: { pr: '9', head: 'c'.repeat(40), main: job.params.main!, protocol: 'preland-importers-v1' } }, +w.at(2)).job;
      const started: string[] = [];
      const room = [{ host: 'server-b', free: 1 }];   // one place for two checks
      dispatchOnce(w.store, loadJobKinds(), { nowMs: +w.at(3), runnerHost: 'hq', alive: () => true, kill: () => {}, launch: j => { started.push(j.key); return 42; }, room: () => room, registryHosts: () => new Set(['server-a', 'server-b']) });
      w.run('server-b');
      const told = await w.tick(3), day = Object.values(told.days)[0]!;
      await w.tick(4);
      const row = (id: string) => w.rows().find(r => r.testId === id)!;
      const seen = { waited: first.waiting, before, avoids: job.params.avoid_hosts, started: started.map(k => k === pr.key ? 'pull request' : 'main'), green: day.green, red: day.red, repairs: failures(w.root).map(f => f.ref), unsteady: row(GREEN).greens?.length, closed: row(GREEN).closed !== undefined, stays: row(GONE).waits };
      ctx.recorder.event('main-red.second-server', seen);
      return JSON.stringify(seen) === JSON.stringify({ waited: 3, before: 0, avoids: 'server-a', started: ['pull request'], green: 1, red: 1, repairs: [RED], unsteady: 1, closed: true, stays: 'server-a' }) ? { ok: true } : simWorldFailure('WAITING-RED-IS-ASKED', JSON.stringify(seen));
    } finally { w.end(); }
  },
}];
