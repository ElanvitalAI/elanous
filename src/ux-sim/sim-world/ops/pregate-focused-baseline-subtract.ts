import { createHash } from 'node:crypto';
import { readPregateReceipt } from '../../../kit/receipt/index.js';
import { redVerdict } from '../../../land-graph/red-receipt.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runPregateLightJob } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-FOCUSED-BASELINE-SUBTRACT',
  title: 'Focused failures subtract the main baseline',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'pregate-baseline');
    const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const put = (file: string, text: string) => { const path = join(repo, file); mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, text); };
    git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
    const mainTest = "import { expect, test } from 'bun:test';\nimport { value } from './calc';\ntest('value', () => expect(value).toBeGreaterThan(0));\ntest('main failure', () => expect(1).toBe(2));\n";
    put('package.json', '{"name":"fixture","private":true}');
    put('scripts/ci-typecheck-changed.ts', 'process.exit(0);\n');
    put('src/with space/calc.ts', 'export const value = 1;\n'); put('src/with space/calc.test.ts', mainTest);
    git('add', '-A'); git('commit', '-qm', 'main'); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    const run = (pr: string, mode: 'shared' | 'extra' | 'fixed' | 'checkout' | 'timeout') => {
      const extra = mode === 'extra';
      if (mode === 'checkout') put('.git/worktrees', 'unavailable');
      if (mode === 'fixed') put('src/with space/calc.test.ts', mainTest.replace('toBe(2)', 'toBe(1)'));
      put('src/with space/calc.ts', `export const value = ${extra ? 3 : 2};\n`);
      if (extra) put('src/with space/calc.test.ts', mainTest + "test('new failure', () => expect(3).toBe(4));\n");
      git('add', '-A'); git('commit', '--allow-empty', '-qm', 'change'); const head = git('rev-parse', 'HEAD');
      const job = { schema: 1, key: `sim-${pr}`, kind: 'pregate-light', by: 'sim', params: { pr, head }, status: 'running' as const, attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: 'fake' };
      const result = runPregateLightJob(job, { stateRoot: root, seatState: root, timeoutMs: 30000, ratchet: null, ensureCommit: () => ({ ok: true }), runRemote: (_head, script) => {
        // Inject a timed-out process only for the detached main run.
        const remote = mode === 'timeout' ? script.replace("spawnSync('bun', ['test', ...mainFiles]", "spawnSync(process.execPath, ['-e', 'process.exit(124)']") : script;
        const p = spawnSync(process.execPath, ['-e', remote], { cwd: repo, encoding: 'utf8' });
        return { kind: 'done', rc: p.status ?? 1, stdout: p.stdout, stderr: p.stderr };
      } });
      const infra = mode === 'timeout' || mode === 'checkout';
      const lane = extra || infra ? 'PREGATE-RED' : 'PREGATE-GREEN';
      const path = join(root, 'RES', 'evidence', lane, `${pr}-${head.slice(0, 12)}-fake`, 'receipt.json');
      const receipt = JSON.parse(readFileSync(path, 'utf8'));
      const dir = receipt.rawDir;
      const parsed = readPregateReceipt(dir, { red: extra || infra });
      ctx.recorder.event('desk.' + mode, { status: receipt.status, failure: receipt.failure, baseline: parsed?.focusedBaseline });
      if (infra) {
        const reason = mode === 'timeout' ? 'TIMEOUT' : 'worktree add failed';
        if (!('rc' in result) || result.rc !== null || receipt.status !== 'ERROR' || !receipt.failure?.includes(reason)
          || readPregateReceipt(dir) || !parsed || redVerdict(parsed)?.kind !== 'infra-only') throw new Error('Invalid infra receipt: ' + mode);
      } else {
        const raw = readFileSync(join(dir, 'baseline-focused.raw'));
        const baseline = parsed?.focusedBaseline;
        if (!raw.includes('(fail) main failure') || createHash('sha256').update(raw).digest('hex') !== receipt.rawSha256['baseline-focused.raw']
          || baseline?.mine !== (extra ? 2 : mode === 'fixed' ? 0 : 1) || baseline.onMain !== 1
          || baseline.newFailures.length !== (extra ? 1 : 0)) throw new Error('Invalid A244 evidence: ' + mode);
      }
      return { result, receipt };
    };
    const one = run('101', 'shared'); const two = run('102', 'extra');
    const fixed = run('103', 'fixed');
    run('104', 'timeout');
    run('105', 'checkout');
    const ok = 'rc' in fixed.result && fixed.result.rc === 0 && 'rc' in one.result && one.result.rc === 0 && one.receipt.status === 'LIGHT_PASS_NOT_FULL_GATE' && one.receipt.reason === 'FOCUSED_PREEXISTING_ONLY'
      && JSON.stringify(one.receipt.focusedBaseline.newRed) === '[]'
      && JSON.stringify(one.receipt.focusedBaseline.preexisting) === '["src/with space/calc.test.ts > main failure"]'
      && 'rc' in two.result && two.result.rc === 1 && two.receipt.status === 'RED' && two.receipt.failure === 'focused'
      && JSON.stringify(two.receipt.focusedBaseline.newRed) === '["src/with space/calc.test.ts > new failure"]'
      && JSON.stringify(two.receipt.focusedBaseline.preexisting) === '["src/with space/calc.test.ts > main failure"]';
    ctx.recorder.event('focused.baseline', { one: one.receipt.focusedBaseline, two: two.receipt.focusedBaseline, ok });
    return ok ? { ok: true } : { ok: false, reason: 'Focused baseline receipt differs from expected', diff: JSON.stringify({ one, two }) };
  },
}];
