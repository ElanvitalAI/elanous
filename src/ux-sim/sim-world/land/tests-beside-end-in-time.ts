// TESTS-BESIDE-END-IN-TIME: a folder of 200 tests stands beside the changed file. Real: the light check's script, git, bun test, the receipt, the desk's
// job store. Replaced: the type checker (always passes), the server (this one runs the script) and the length of the budget (seconds, not minutes).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseJobKinds, submit, finish, fileDeskStore, type Job } from '../../../kit/gate-desk/index.js';
import { runPregateLightJob } from '../../../kit/gate-desk/live.js';
import type { PregateDeltaLink } from '../../../cli/receipt-delta.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HOSTS = ['one', 'two'] as const;
const kinds = () => parseJobKinds(readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));

function world(root: string, name: string) {
  const repo = join(root, name); mkdirSync(repo, { recursive: true });
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const put = (path: string, text: string) => { mkdirSync(join(repo, path, '..'), { recursive: true }); writeFileSync(join(repo, path), text); };
  const commit = (say: string) => { git('add', '-A'); git('commit', '-qm', say); return git('rev-parse', 'HEAD'); };
  git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
  put('scripts/ci-typecheck-changed.ts', 'process.exit(0);\n');
  put('src/app/one.ts', 'export const one = 1;\n'); put('src/app/shared.ts', 'export const shared = 1;\n');
  put('src/app/one.test.ts', "import { expect, test } from 'bun:test';\nimport { one } from './one';\ntest('one is one', () => expect(one).toBe(1));\n");
  put('src/ux-sim/sim-world/land/scene.ts', 'export const scene = 1;\n');
  for (let i = 0; i < 200; i++) {
    put(`src/app/other-${i}.test.ts`, `import { test } from 'bun:test';\nimport { shared } from './shared';\ntest('other ${i}', async () => { if (shared) await Bun.sleep(400); });\n`);
    put(`src/ux-sim/sim-world/land/other-${i}.test.ts`, `import { test } from 'bun:test';\ntest('scene ${i}', async () => { await Bun.sleep(400); });\n`);
  }
  put('src/ux-sim/worlds/packs/land/scene.yaml', 'schema: 1\nworld: land\nscenarios:\n  - id: SCENE\n    module: src/ux-sim/sim-world/land/scene.ts\n');
  put('bin/elanous.mjs', "console.log(JSON.stringify({ schema: 'simkit-receipt@1', verdict: 'green', totals: { pass: 1, failures: 0 } }));\n");
  git('update-ref', 'refs/remotes/origin/main', commit('main'));
  const main = git('rev-parse', 'HEAD'), state = join(root, name + '-state'), seat = join(root, name + '-seat'); mkdirSync(state, { recursive: true });
  /** One check of HEAD, as the desk runs it, after `delta` (a receipt of an older head) when given, with `budgetMs` for the tests beside. */
  const check = (pr: number, budgetMs = 4_000, delta: PregateDeltaLink | null = null) => {
    const head = git('rev-parse', 'HEAD'); git('checkout', '-q', '--detach');
    const at = new Date().toISOString(), began = Date.now();
    const job = { schema: 1, key: `pregate-light-${pr}`, kind: 'pregate-light', by: 'OP', params: { pr: String(pr), head }, status: 'running', attempt: 1, host: HOSTS[0], submittedAt: at, queuedAt: at, updatedAt: at } as Job;
    const out = runPregateLightJob(job, { stateRoot: state, seatState: seat, timeoutMs: 60_000, ratchet: null, ensureCommit: () => ({ ok: true }), delta: () => delta,
      runRemote: (_head, script) => {
        const short = script.replace(/const besideMs = (\d+)/u, (_all, ms) => `const besideMs = ${Math.min(Number(ms), budgetMs)}`);
        if (short === script) throw new Error('the check has no time for the tests beside');
        const r = spawnSync(process.execPath, ['-e', short], { cwd: repo, encoding: 'utf8', timeout: 60_000, env: { ...process.env, CLAUDECODE: undefined, AGENT: undefined, REPL_ID: undefined } });
        return r.error ? { kind: 'infra', reason: 'remote-run-timeout', stage: 'run-timeout' } : { kind: 'done', rc: r.status ?? 1, stdout: r.stdout, stderr: r.stderr };
      } });
    const path = 'receiptPath' in out ? out.receiptPath : undefined;
    return { out, sec: (Date.now() - began) / 1000, receipt: path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Record<string, any> : null };
  };
  const due = () => existsSync(join(state, 'gate-desk/wide-check-due.jsonl')) ? readFileSync(join(state, 'gate-desk/wide-check-due.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
  return { put, commit, check, due, main, repo };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TESTS-BESIDE-END-IN-TIME',
  title: 'A folder of 200 tests beside a changed file does not use up the time of the check',
  async run(ctx) {
    const red: string[] = [], say = (r: unknown) => JSON.stringify(r).slice(0, 500);
    {
      const w = world(ctx.universeRoot, 'same-name');
      w.put('src/app/one.ts', 'export const one = 2;\n'); w.commit('breaks its own test');
      const { receipt, sec } = w.check(1);
      ctx.recorder.event('beside.same-name', { failure: receipt?.failure, focused: receipt?.focused });
      if (receipt?.failure !== 'focused' || receipt.focused.join() !== 'src/app/one.test.ts') red.push(`C1: the broken test of the same name must be found and nothing else of the folder run (${sec} s): ${say(receipt)}`);
    }
    {
      const w = world(ctx.universeRoot, 'imported-by-200');
      w.put('src/app/shared.ts', 'export const shared = 2;\n'); w.put('src/app/one.ts', 'export const one = 1; // again\n'); w.commit('reaches 200 tests');
      const { out, receipt, sec } = w.check(2), left: string[] = receipt?.selection?.late ?? [], due = w.due();
      ctx.recorder.event('beside.imported', { failure: receipt?.failure ?? null, all: (receipt?.focused?.length ?? 0) + left.length, own: receipt?.focused?.includes('src/app/one.test.ts') });
      if (!receipt || receipt.failure || sec > 45) red.push(`C1: 200 importing tests must not use up the check (${sec} s): ${say(out)}`);
      else if (!receipt.focused.includes('src/app/one.test.ts') || receipt.focused.length < 2 || !left.length || receipt.focused.length + left.length !== 201) red.push(`C1: the receipt must name what ran and what was left out: ran ${receipt.focused.length}, left ${left.length}`);
      else if (due.length !== 1 || due[0].pr !== 2 || due[0].late.length !== left.length) red.push(`C1: what was left out goes to the check after landing: ${say(due)}`);
    }
    {
      const w = world(ctx.universeRoot, 'scenes-only');
      w.put('src/ux-sim/sim-world/land/scene.ts', 'export const scene = 2;\n'); w.commit('one scene');
      const { receipt } = w.check(3);
      ctx.recorder.event('beside.scenes-only', { failure: receipt?.failure ?? null, focused: receipt?.focused });
      if (!receipt || receipt.failure || receipt.focused.join() !== 'land/scene') red.push(`E1: a pull request of scenes alone runs its scene and none of the folder: ${say(receipt)}`);
    }
    {
      const w = world(ctx.universeRoot, 'after-a-receipt');
      symlinkSync(join(import.meta.dir, '../../../self-implement'), join(w.repo, 'src/self-implement'), 'dir');
      w.put('src/app/one.ts', 'export const one = 1; // again\n'); const parentHead = w.commit('the head with a receipt');
      w.put('src/app/mine.test.ts', "import { expect, test } from 'bun:test';\nimport { one } from './one';\ntest('mine', () => expect(one).toBe(2));\n"); w.commit('its own test, broken');
      const { receipt } = w.check(5, 1, { parentHead, measuredMain: w.main, parentLane: 'sim', parentDigest: 'sim', files: ['src/app/mine.test.ts'], focused: ['src/app/one.test.ts'] } as PregateDeltaLink);
      ctx.recorder.event('beside.short-check', { failure: receipt?.failure, focused: receipt?.focused });
      if (!receipt?.delta || receipt.failure !== 'focused' || !receipt.focused.includes('src/app/mine.test.ts')) red.push(`E1: in the short check the PR's own test runs to its end though it imports a changed file and there is no time beside: ${say(receipt)}`);
    }
    {
      const w = world(ctx.universeRoot, 'index-and-no-time');
      w.put('src/box/index.ts', 'export const box = 2;\n'); w.put('src/box/uses.spec.ts', "import { expect, test } from 'bun:test';\nimport { box } from './index';\ntest('box', () => expect(box).toBe(1));\n"); w.commit('box');
            const found = w.check(6);
      ctx.recorder.event('beside.index', { failure: found.receipt?.failure, focused: found.receipt?.focused });
      if (found.receipt?.failure !== 'focused' || !found.receipt.focused.includes('src/box/uses.spec.ts')) red.push(`E1: a test that imports './index' belongs to the changed index file: ${say(found.receipt)}`);
    }
    {
      const w = world(ctx.universeRoot, 'none-ends');
      w.put('src/app/shared.ts', 'export const shared = 2;\n'); w.commit('only importing tests, no time');
      const { out, receipt } = w.check(8, 1);
      ctx.recorder.event('beside.none-ends', { failure: receipt?.failure ?? null, passed: 'rc' in out && out.rc === 0 });
      if ('rc' in out && out.rc === 0) red.push(`E1: when not one test came to its end the check has not passed: ${say(out)}`);
    }
    {
      const store = fileDeskStore(join(ctx.universeRoot, 'desk')), k = kinds(), ask = (head: string, now: number) => submit(store, k, { kind: 'pregate-light', by: 'OP', params: { pr: '4', head } }, now);
      const late = (key: string, host: string, now: number) => {
        const cur = store.read(key)!; store.write({ ...cur, status: 'running', host });
        const { failed: _failed, ...out } = runPregateLightJob({ ...cur, host }, { stateRoot: ctx.universeRoot, seatState: join(ctx.universeRoot, 'seat'), timeoutMs: 1, ratchet: null, ensureCommit: () => ({ ok: true }), runRemote: () => ({ kind: 'infra', reason: 'remote-run-timeout', stage: 'run-timeout' }) }) as Record<string, any>;
        finish(store, key, cur.attempt, { ...out, rc: null, failed: true } as any, now);
      };
      const head = 'a'.repeat(40), { job } = ask(head, 0); late(job.key, HOSTS[0], 1_000);
      const second = ask(head, 2_000); if (second.job.status === 'queued') late(job.key, HOSTS[1], 3_000);
      const third = ask(head, 4_000), other = ask('b'.repeat(40), 5_000);
      ctx.recorder.event('beside.twice', { second: second.job.status, third: third.job.status, why: third.job.result?.why?.replace(/[0-9a-f]{12}/u, 'rules'), newHead: other.job.status });
      if (second.job.status !== 'queued') red.push('U1: the first time-out goes to another server');
      if (third.job.status !== 'failed' || third.job.attempt !== 2 || !third.job.result?.why?.includes('one, two')) red.push(`U1: a head that ran out of time twice by the same rules is not started a third time: ${say(third.job)}`);
      if (other.job.status !== 'queued') red.push('U1: a new head starts again');
      // the same two time-outs, but by the rules of an older build: the check itself changed since
      const old = store.read(job.key)!; store.write({ ...old, result: { ...old.result!, why: old.result!.why!.replace(/by rules [0-9a-f]{12} /u, 'by rules 0123456789ab ') } });
      const changed = ask(head, 6_000); ctx.recorder.event('beside.changed-rules', { status: changed.job.status });
      if (changed.job.status !== 'queued') red.push(`U1: a change of the check itself starts the head again: ${say(changed.job)}`);
    }
    return red.length ? simWorldFailure(red.join(' · ')) : { ok: true };
  },
}];
