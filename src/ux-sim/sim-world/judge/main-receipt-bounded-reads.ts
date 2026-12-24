import { requiredSceneFixture } from '../../../kit/gate-desk/main-trip-fixture.js';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GitRun } from '../../../git-fs/smart-run.js';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import { judgeCell, type ReceiptFacts } from '../../../judge-butler/done-when.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { acceptPullReceipt, makePullReceiptUpload, readPullEnvelope } from '../../../kit/gate-desk/pull.js';
import { readPregateReceipt } from '../../../kit/receipt/index.js';
import type { GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'MAIN-RECEIPT-BOUNDED-READS', pr = 1527;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A two-commit PR travels twice and the same written receipt is judged with bounded history reads',
  async run(ctx) {
    const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'sc-1527-joined-'));
    const repo = join(root, 'repo'); mkdirSync(repo);
    const failures: string[] = [];
    const equal = (part: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const git: GitRun = (args, opts) => {
      const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: opts?.timeoutMs ?? 15_000, maxBuffer: 16 * 1024 * 1024 });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? String(r.error ?? '') };
    };
    const run = (...args: string[]) => { const r = git(args); if (r.status !== 0) throw new Error(`fixture ${args[0]}: ${r.stderr}`); return r.stdout.trim(); };
    const put = (path: string, source: string) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), source); };
    const commit = (title: string, body = '') => { run('add', '.'); run('commit', '-qm', title, '-m', body); return run('rev-parse', 'HEAD'); };
    try {
      run('init', '-qb', 'main'); run('config', 'user.name', 'SC-1527'); run('config', 'user.email', 'scene@example.invalid');
      put('package.json', '{"name":"receipt-joined-scene"}');
      put('src/part.ts', 'export const existing = 0;\n');
      requiredSceneFixture(repo, put);
      const base = commit('base');
      run('switch', '-qc', 'pr');
      put('src/part.ts', 'export const existing = 0;\nexport const firstPart = 1;\n');
      put('src/first.test.ts', "import { expect, test } from 'bun:test';\nimport { existing } from './part';\ntest('first PR commit', () => expect(existing).toBe(0));\n");
      commit('first PR commit');
      put('src/second.ts', 'export const secondPart = 2;\n');
      put('src/second.test.ts', "import { expect, test } from 'bun:test';\ntest('second PR commit', () => expect(2).toBe(2));\n");
      const head = commit('second PR commit');
      run('switch', 'main'); run('merge', '--squash', head);
      const landing = commit(id, `칸: ${id}`);
      const files = ['src/part.ts', 'src/first.test.ts', 'src/second.ts', 'src/second.test.ts'];
      const tests = ['src/first.test.ts', 'src/second.test.ts'];
      const kinds = loadJobKinds();
      const runner: GateRemoteRunner = {
        local(_cmd, args) {
          if (args[0] === 'push') return { rc: 0, stdout: '', stderr: '' };
          const r = git(args); return { rc: r.status, stdout: r.stdout, stderr: r.stderr };
        },
        ssh() { throw new Error('the isolated pull transport never uses SSH'); },
      };
      const histories = new Map<number, Map<number, string>>();
      const makeHistory = (count: number) => {
        run('switch', '-qc', `later-${count}`, landing);
        const merged = new Map([[pr, landing]]);
        for (let i = 1; i <= count; i++) {
          if (i === count / 6) put('src/part.ts', readFileSync(join(repo, 'src/part.ts'), 'utf8') + '// retained product\n');
          else if (i === count / 2) put('src/first.test.ts', readFileSync(join(repo, 'src/first.test.ts'), 'utf8') + '// retained first test\n');
          else if (i === count * 5 / 6) put('src/second.test.ts', readFileSync(join(repo, 'src/second.test.ts'), 'utf8') + '// retained second test\n');
          else put('notes.txt', `unrelated landed PR ${i}\n`);
          merged.set(pr + i, commit(`later PR ${i}`));
        }
        histories.set(count, merged);
        return run('rev-parse', 'HEAD');
      };
      const main30 = makeHistory(30), main300 = makeHistory(300);
      const measure = (name: string, measuredOn: string) => {
        const state = join(root, name), store = liveDeskStore(state);
        const job = submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: String(pr), head, merged: 'true', on_main: measuredOn } }, Date.now()).job;
        const step = () => runJobOnce(state, job.key, Date.now, { pregateBoundary: { runner, seatState: state, pull: true }, onPregateLightDone() {} });
        for (const host of ['server-a', 'server-b']) {
          const before = store.read(job.key)!;
          store.write({ ...before, status: 'running', host, startedAt: new Date().toISOString() });
          step();
          const launched = store.read(job.key)!;
          const envelope = launched.remoteRun && readPullEnvelope(state, launched.remoteRun.id);
          if (!envelope) throw new Error(`U1/${name}/${host}: the submit did not launch a real trip`);
          const command = /ELANOUS_STATE_DIR="\$W\/state" ELANOUS_GATE_REMOTE_CHILD=1 [\s\S]*? <\/dev\/null/u.exec(envelope.script)?.[0];
          if (!command) throw new Error(`U1/${name}: no workload in the shipped envelope`);
          // Execute the actual generated workload, including real Bun test files. Only transport is local.
          const result = spawnSync('sh', ['-c', command], { cwd: repo, encoding: 'utf8', timeout: 60_000,
            env: { ...process.env, W: state, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
          if (result.error || result.status !== 0) throw new Error(`U1/${name}/${host}: ${result.stderr || result.error}`);
          const rows = result.stdout.split('\n').filter(l => l.startsWith('__GATE_DESK_MAIN__ ')).map(l => JSON.parse(l.slice('__GATE_DESK_MAIN__ '.length)));
          equal(`C2/${name}/${host}/whole-PR-tests`, tests, rows[0]?.tests);
          equal(`U1/${name}/${host}/workload-green`, 'green', rows[0]?.verdict);
          const uploaded = acceptPullReceipt(state, makePullReceiptUpload(envelope, { rc: 0, stdout: result.stdout,
            stderr: result.stderr + '\n__GATE_REMOTE_RC=0\n', ms: 1 }));
          equal(`U1/${name}/${host}/real-upload`, true, uploaded.ok);
          step();
          const after = store.read(job.key)!;
          if (host === 'server-a') {
            equal(`U1/${name}/first-trip-requeued`, 'queued', after.status);
            equal(`U1/${name}/first-trip-no-receipt`, undefined, after.result?.receiptPath);
            equal(`U1/${name}/second-host-required`, true, after.params.avoid_hosts?.split(',').includes(host));
            if (after.status !== 'queued') return null;
          }
        }
        const completed = store.read(job.key)!;
        equal(`U1/${name}/published-receipt`, true, !!completed.result?.receiptPath);
        if (!completed.result?.receiptPath) return null;
        const dir = dirname(completed.result.receiptPath), parsed = readPregateReceipt(dir, { expectedPr: pr });
        equal(`U1/${name}/reader-keeps-job-identity`, { pr, head, measuredOn, servers: ['server-a', 'server-b'], tests, scenes: [] },
          parsed && { pr: parsed.pr, head: parsed.head, measuredOn: parsed.measuredOn, servers: parsed.servers, tests: parsed.tests, scenes: parsed.scenes });
        return parsed;
      };
      const judge = (name: string, measuredOn: string, merged: Map<number, string>, expected: string) => {
        const parsed = measure(name, measuredOn);
        if (!parsed) return null;
        // The judge consumes exactly the receipt published above; no handcrafted fields or git-read cache.
        const receipt: ReceiptFacts = { ...parsed, focusedFiles: parsed.focused.length, focused: { exit: parsed.focusedExit ?? 1 } };
        const reads: string[][] = [];
        const countedGit: GitRun = (args, opts) => { reads.push([...args]); return git(args, opts); };
        const deps: CollectorDeps = { merged, landedHead: () => head, mainReceiptGit: countedGit,
          prMeta: n => ({ head, files, title: n === 2000 ? 'OTHER-CELL' : id, body: n === 2000 ? '' : `칸: ${id}` }), cells: [{ id, title: id }], receipt: () => receipt,
          security: () => [], securityPostLand: () => true };
        const facts = collectPrFacts([pr], deps);
        equal(`C1/${name}/completed-proof`, true, !!facts.get(pr)?.mainReceiptProof);
        equal(`C1/${name}/within-60-git-calls`, true, reads.length <= 60);
        equal(`C1/${name}/one-history-log`, 1, reads.filter(args => args[0] === 'log').length);
        const verdict = judgeCell({ id, title: id, status: 'yellow', evidence: `PR #${pr}` }, facts);
        const actual = verdict.kind === 'sign' ? 'accepted' : /main-receipt-[a-z-]+/u.exec(verdict.why)?.[0] ?? verdict.why;
        equal(`${expected === 'accepted' ? 'U1' : 'E1'}/${name}/job-to-judge`, expected, actual);
        ctx.recorder.event('judge.main-receipt-bounded-reads', { name, laterCommits: merged.size - 1, gitCalls: reads.length, tests: parsed.tests, expected, actual });
        return reads.length;
      };
      const calls30 = judge('later-30', main30, histories.get(30)!, 'accepted');
      const calls300 = judge('later-300', main300, histories.get(300)!, 'accepted');
      equal('C1/30-and-300-have-equal-read-cost', calls30, calls300);
      run('switch', '-qc', 'lost-part', main300);
      put('src/second.ts', '// the landed product part disappeared\n');
      const lost = commit('OTHER-CELL removes a part');
      judge('removed-after-300', lost, new Map([...histories.get(300)!, [2000, lost]]), 'main-receipt-part-lost');
      run('switch', '-qc', 'reverted', main300);
      const undo = git(['revert', '--no-commit', landing]);
      if (undo.status !== 0 && undo.status !== 1) throw new Error(undo.stderr);
      // Keep runnable tests so a GREEN job still has to be refused for the actual product revert.
      run('restore', '--source', main300, '--staged', '--worktree', '--', ...tests);
      put('src/part.ts', run('show', `${base}:src/part.ts`) + '\n');
      run('add', 'src/part.ts');
      if (run('ls-files', '-u')) throw new Error('fixture revert has an unresolved product conflict');
      const reverted = commit('Revert landed product', `This reverts commit ${landing}.`);
      judge('reverted-after-300', reverted, new Map([...histories.get(300)!, [2001, reverted]]), 'main-receipt-reverted');
      ctx.recorder.event('judge.main-receipt-cost-comparison', { calls30, calls300, failures });
      return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
