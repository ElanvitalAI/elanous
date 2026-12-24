import { execFileSync, spawnSync } from 'node:child_process';
import { gitAt } from '../../../git-fs/smart-run.js';
import { prefetchPrHeads } from '../../../cli/land-graph-cli.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { prNewTests } from '../../../agent-substrate/self-review-cli.js';
import { verifyAppendOnlyConflictEvidence } from '../../../cli/pr-land-overlap-evidence.js';
import { receiptDelta, planPregateDelta } from '../../../cli/receipt-delta.js';
import { defaultCmdRunner, type CmdRunner } from '../../../autopilot/pr-manager.js';
import { runReviewRunnerGuardCli } from '../../../../scripts/review-runner-guard.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyCleanCheckout, type CheckoutDeps } from '../../../../scripts/landing-heal/clean-checkout.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GIT-ASKS-WITHOUT-FETCHING',
  title: 'Commit existence checks do not fetch',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'git-asks-'));
    try {
      const remote = join(dir, 'remote');
      const clone = join(dir, 'clone');
      const log = join(dir, 'calls');
      const upload = join(dir, 'upload-pack');
      writeFileSync(log, '');
      writeFileSync(upload, `#!/bin/sh\nprintf 'call\\n' >> '${log}'\nexec git-upload-pack "$@"\n`, { mode: 0o755 });
      const git = (cwd: string, args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      git(dir, ['init', '-q', remote]);
      git(remote, ['config', 'uploadpack.allowFilter', 'true']);
      git(remote, ['config', 'uploadpack.allowAnySHA1InWant', 'true']);
      git(remote, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'first']);
      const local = git(remote, ['rev-parse', 'HEAD']);
      git(dir, ['clone', '-q', '--filter=blob:none', `file://${remote}`, clone]);
      const reviewClone = join(dir, 'review');
      const guardClone = join(dir, 'guard');
      const landClone = join(dir, 'land');
      const evidenceClone = join(dir, 'evidence');
      for (const path of [reviewClone, guardClone, landClone, evidenceClone]) {
        git(dir, ['clone', '-q', '--filter=blob:none', `file://${remote}`, path]);
        git(path, ['config', 'remote.origin.uploadpack', upload]);
      }
      git(clone, ['config', 'remote.origin.uploadpack', upload]);
      git(remote, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'second']);
      const missing = git(remote, ['rev-parse', 'HEAD']);
      git(remote, ['update-ref', 'refs/pull/1/head', missing]);
      const observations: Array<{ status: string; calls: number }> = [];
      const deps: CheckoutDeps = {
        now: Date.now,
        git: (args, options) => {
          try {
            const output = execFileSync('git', args, { ...options, cwd: clone, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
            if (args[0] === 'cat-file') observations.push({ status: 'yes', calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length });
            return output;
          } catch (error) {
            if (args[0] === 'cat-file') observations.push({ status: 'not here', calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length });
            throw error;
          }
        },
        run: args => args[0] === 'test' ? '1 pass\n0 fail\nRan 1 test across 1 file.' : 'installed',
      };
      const fetched = verifyCleanCheckout({ pr: 1, mergeSha: missing, files: ['src/a.test.ts'], deps });
      const localResult = verifyCleanCheckout({ pr: 2, mergeSha: local, files: ['src/a.test.ts'], deps });
      ctx.recorder.event('commit-probes', { observations, fetched: fetched.ok, local: localResult.ok });
      const failures: string[] = [];
      const missingPart = 'An existence check of a missing commit makes no call to the remote and says «not here»';
      const fetchPart = 'the explicit fetch after it still brings the commit';
      const localPart = 'a check of a commit that is here says yes';
      const report = (part: string, expected: unknown, observed: unknown) => {
        for (const row of ['C1', 'U1']) failures.push(`${row} ${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      };
      if (observations[0]?.status !== 'not here' || observations[0]?.calls !== 0)
        report(missingPart, { status: 'not here', calls: 0 }, observations[0]);
      if (!fetched.ok || observations[1]?.status !== 'yes' || observations[1]?.calls !== 1)
        report(fetchPart, { ok: true, status: 'yes', calls: 1 }, { ok: fetched.ok, ...observations[1] });
      if (!localResult.ok || observations[2]?.status !== 'yes' || observations[2]?.calls !== 1)
        report(localPart, { ok: true, status: 'yes', calls: 1 }, { ok: localResult.ok, ...observations[2] });
      // Run the real review and guard entrypoints, with Git's remote recorded outside the product.
      writeFileSync(log, '');
      const reviewEvents: Array<{ command: string; status: number | null; calls: number }> = [];
      const at = gitAt(reviewClone);
      const reviewGit: typeof at = (args, opts) => {
        const out = at(args, opts);
        if (args[0] === 'cat-file' || args[0] === 'fetch') reviewEvents.push({ command: args[0], status: out.status, calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length });
        return out;
      };
      prNewTests(reviewGit, missing, 'master', []);
      prNewTests(reviewGit, local, 'master', []);
      ctx.recorder.event('review-probes', { reviewEvents });
      const reviewExpected = [
        { command: 'cat-file', status: 128, calls: 0 },
        { command: 'fetch', status: 0, calls: 1 },
        { command: 'cat-file', status: 0, calls: 1 },
      ];
      if (JSON.stringify(reviewEvents) !== JSON.stringify(reviewExpected)) failures.push(`C1 review probes and fetch: expected ${JSON.stringify(reviewExpected)}, observed ${JSON.stringify(reviewEvents)}`);

      writeFileSync(log, '');
      const guardEvents: Array<{ command: string; status: number | null; calls: number }> = [];
      const lines: string[] = [];
      const guardDeps = {
        git: (args: string[], env?: NodeJS.ProcessEnv) => {
          const r = spawnSync('git', args, { cwd: guardClone, encoding: 'utf8', ...(env ? { env } : {}) });
          const command = args[0] === '-C' ? args[2] : args[0];
          if (command === 'cat-file' || command === 'fetch') guardEvents.push({ command, status: r.status, calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length });
          return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
        },
        gh: () => ({ status: 1, stdout: '', stderr: '' }), now: Date.now, host: 'sim', pid: process.pid,
        pidAlive: () => false, print: (line: string) => lines.push(line), home: dir,
      };
      const preflight = (head: string) => runReviewRunnerGuardCli(['preflight', '1', '--head', head, '--base-ref', 'master', '--repo', guardClone, '--ledger-root', join(dir, 'ledger')], guardDeps);
      const first = preflight(missing);
      const second = preflight(local);
      ctx.recorder.event('guard-probes', { guardEvents, first, second, lines });
      const guardExpected = [
        { command: 'cat-file', status: 128, calls: 0 },
        { command: 'fetch', status: 0, calls: 1 },
        { command: 'fetch', status: 0, calls: 2 },
        { command: 'cat-file', status: 0, calls: 2 },
        { command: 'fetch', status: 0, calls: 3 },
      ];
      if (first !== 0 || second !== 0 || JSON.stringify(guardEvents) !== JSON.stringify(guardExpected)) failures.push(`C1 guard probes and fetch: expected ${JSON.stringify({ first: 0, second: 0, guardEvents: guardExpected })}, observed ${JSON.stringify({ first, second, guardEvents })}`);
      writeFileSync(log, '');
      const landEvents: Array<{ command: string; status: number | null; calls: number }> = [];
      const landRun = (args: string[], env?: NodeJS.ProcessEnv) => {
        const r = spawnSync('git', args, { cwd: landClone, encoding: 'utf8', ...(env ? { env } : {}) });
        landEvents.push({ command: args[0]!, status: r.status, calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length });
        return { status: r.status };
      };
      // The remote's initial branch is master; the land prefetch fetches main as well as pull refs.
      git(remote, ['update-ref', 'refs/heads/main', local]);
      const car = (number: number, head: string) => ({ number, head }) as PrInfo;
      const landOk = prefetchPrHeads(landClone, [car(1, missing), car(2, local)], landRun);
      const repeatedOk = prefetchPrHeads(landClone, [car(1, missing)], landRun);
      ctx.recorder.event('land-probes', { landEvents, landOk, repeatedOk });
      const landExpected = [
        { command: 'cat-file', status: 128, calls: 0 },
        { command: 'cat-file', status: 0, calls: 0 },
        { command: 'fetch', status: 0, calls: 1 },
        { command: 'cat-file', status: 0, calls: 1 },
        { command: 'fetch', status: 0, calls: 2 },
      ];
      if (!landOk || !repeatedOk || JSON.stringify(landEvents) !== JSON.stringify(landExpected)) failures.push(`C1 land probes and fetch: expected ${JSON.stringify({ landOk: true, repeatedOk: true, landEvents: landExpected })}, observed ${JSON.stringify({ landOk, repeatedOk, landEvents })}`);
      writeFileSync(log, '');
      const evidenceEvents: Array<{ command: string; ok: boolean; calls: number }> = [];
      const evidenceRun: CmdRunner = (cmd, args, opts) => {
        const result = defaultCmdRunner(cmd, args, opts);
        if (cmd === 'git' && (args[0] === 'cat-file' || args[0] === 'fetch')) evidenceEvents.push({ command: args[0], ok: result.ok, calls: readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length });
        return result;
      };
      const evidenceInput = {
        evidencePath: 'fixture', pr: 1, expectedHead: local, remote: 'origin', branch: 'main', cwd: evidenceClone,
        readFile: () => JSON.stringify({ pr: 1, head: local, gate: { head: local, baseCommit: missing, passed: true } }),
        run: evidenceRun,
      };
      const absent = verifyAppendOnlyConflictEvidence(evidenceInput, local);
      const brought = evidenceRun('git', ['fetch', '--no-tags', 'origin', missing], { cwd: evidenceClone });
      const present = verifyAppendOnlyConflictEvidence(evidenceInput, local);
      ctx.recorder.event('evidence-probes', { evidenceEvents, absent, present, fetched: brought.ok });
      const evidenceExpected = [
          { command: 'cat-file', ok: false, calls: 0 },
          { command: 'fetch', ok: true, calls: 1 },
          { command: 'cat-file', ok: true, calls: 1 },
        ];
      if (absent.ok || absent.reason !== 'gate-base-not-common-ancestor' || !brought.ok || present.ok ||
        JSON.stringify(evidenceEvents) !== JSON.stringify(evidenceExpected)) failures.push(`C1 evidence probes and fetch: expected ${JSON.stringify({ absent: { ok: false, reason: 'gate-base-not-common-ancestor' }, fetched: true, presentOk: false, evidenceEvents: evidenceExpected })}, observed ${JSON.stringify({ absent, fetched: brought.ok, presentOk: present.ok, evidenceEvents })}`);

      // Blob reads in receipt-delta must still lazy-fetch: excluding a present test is unsafe.
      const sourceRepo = join(dir, 'receipt-source');
      git(dir, ['init', '-q', sourceRepo]);
      git(sourceRepo, ['config', 'uploadpack.allowFilter', 'true']);
      git(sourceRepo, ['config', 'user.name', 'Test']);
      git(sourceRepo, ['config', 'user.email', 'test@example.invalid']);
      git(sourceRepo, ['config', 'commit.gpgsign', 'false']);
      git(sourceRepo, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'initial']);
      const src = join(sourceRepo, 'src');
      mkdirSync(src);
      writeFileSync(join(src, 'core.ts'), 'export const value = 1;\n');
      writeFileSync(join(src, 'core.test.ts'), 'test(\"core\", () => {});\n');
      git(sourceRepo, ['add', '.']); git(sourceRepo, ['commit', '-qm', 'first']);
      const previous = git(sourceRepo, ['rev-parse', 'HEAD']);
      writeFileSync(join(src, 'core.ts'), 'export const value = 2;\n');
      git(sourceRepo, ['add', '.']); git(sourceRepo, ['commit', '-qm', 'second']);
      const current = git(sourceRepo, ['rev-parse', 'HEAD']);
      const receiptClones = [join(dir, 'receipt-a'), join(dir, 'receipt-b')];
      for (const path of receiptClones) {
        git(dir, ['clone', '-q', '--no-checkout', '--filter=blob:none', `file://${sourceRepo}`, path]);
        git(path, ['config', 'remote.origin.uploadpack', upload]);
      }
      writeFileSync(log, '');
      const delta = receiptDelta(receiptClones[0]!, previous, current);
      const plan = planPregateDelta(receiptClones[1]!, previous, current);
      const blobCalls = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length;
      ctx.recorder.event('receipt-object-reads', { delta, plan, blobCalls });
      if (delta.verdict !== 'delta' || JSON.stringify(delta.affectedChecks) !== JSON.stringify(['changed-tsc', 'src/core.test.ts']) ||
        !plan || JSON.stringify(plan.focused) !== JSON.stringify(['src/core.test.ts']) || blobCalls < 2)
        failures.push(`C1 receipt object reads: expected ${JSON.stringify({ verdict: 'delta', affectedChecks: ['changed-tsc', 'src/core.test.ts'], focused: ['src/core.test.ts'], minimumBlobCalls: 2 })}, observed ${JSON.stringify({ delta, plan, blobCalls })}`);
      return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
