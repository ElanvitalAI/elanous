import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { loadSimKitPolicy } from '../../simkit/policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-FOCUSED-BASELINE-SUBTRACT-SPACES',
  title: 'Light pregate subtracts only matching main failures in a focused file with spaces',
  async run({ universeRoot, recorder, seed }) {
    const { isolation, run } = loadSimKitPolicy();
    const cwd = mkdtempSync(join(universeRoot, 'checkout-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    const commit = (message: string) => {
      git('add', '-A');
      git('-c', 'user.name=SimKit', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', message);
      return git('rev-parse', 'HEAD');
    };
    git('init', '-q');
    // Keep the unrelated changed-tsc stage green in this synthetic checkout.
    mkdirSync(join(cwd, 'scripts'));
    writeFileSync(join(cwd, 'scripts', 'ci-typecheck-changed.ts'), 'process.exit(0);\n');
    const file = 'focused case.test.ts';
    const mainTest = "import { test } from 'bun:test';\ntest('existing', () => { throw Error('existing'); });\n";
    writeFileSync(join(cwd, file), mainTest);
    const main = commit('main');
    git('update-ref', 'refs/remotes/origin/main', main);

    for (const regression of [false, true]) {
      writeFileSync(join(cwd, file), mainTest + (regression
        ? "test('new', () => { throw Error('new'); });\n" : "test('passing', () => {});\n"));
      const head = commit(regression ? 'mixed failures' : 'existing failure only');
      const job = {
        schema: 1, key: `pregate-${head}`, kind: 'pregate-light', by: 'sim', params: { pr: String(seed), head },
        status: 'running' as const, attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: isolation.probeHost,
      };
      const outcome = runPregateLightJob(job, {
        seatState: universeRoot, stateRoot: universeRoot, timeoutMs: run.sceneKillMs, ratchet: null,
        ensureCommit: (_, sha) => ({ ok: git('rev-parse', 'HEAD') === sha }),
        runRemote: (_, script, timeout) => {
          const result = spawnSync(process.execPath, ['-e', script], { cwd, encoding: 'utf8', timeout });
          if (result.error) throw result.error;
          return { kind: 'done', rc: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
        },
      });
      if (!('receiptPath' in outcome) || !outcome.receiptPath) return { ok: false, diff: JSON.stringify(outcome) };
      const { status, reason, failure, focusedBaseline } = JSON.parse(readFileSync(outcome.receiptPath, 'utf8'));
      const observed = { status, reason, failure, focusedBaseline };
      recorder.event('pregate.light', observed);
      const verdict = regression
        ? status === 'RED' && failure === 'focused' && !reason
        : status === 'LIGHT_PASS_NOT_FULL_GATE' && reason === 'FOCUSED_PREEXISTING_ONLY' && !failure;
      if (!verdict || focusedBaseline?.mainSha !== main ||
          !isDeepStrictEqual(focusedBaseline.preexisting, [`${file} > existing`]) ||
          !isDeepStrictEqual(focusedBaseline.newRed, regression ? [`${file} > new`] : [])) {
        return { ok: false, diff: JSON.stringify({ regression, ...observed }) };
      }
    }
    return { ok: true };
  },
}];
