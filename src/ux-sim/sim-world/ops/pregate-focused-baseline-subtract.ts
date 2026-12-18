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
    put('src/calc.ts', 'export const value = 1;\n'); put('src/calc.test.ts', mainTest);
    git('add', '-A'); git('commit', '-qm', 'main'); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    const run = (pr: string, extra: boolean) => {
      put('src/calc.ts', `export const value = ${extra ? 3 : 2};\n`);
      if (extra) put('src/calc.test.ts', mainTest + "test('new failure', () => expect(3).toBe(4));\n");
      git('add', '-A'); git('commit', '-qm', 'change'); const head = git('rev-parse', 'HEAD');
      const job = { schema: 1, key: `sim-${pr}`, kind: 'pregate-light', by: 'sim', params: { pr, head }, status: 'running' as const, attempt: 1, submittedAt: '', queuedAt: '', updatedAt: '', host: 'fake' };
      const result = runPregateLightJob(job, { stateRoot: root, seatState: root, timeoutMs: 30000, ratchet: null, ensureCommit: () => ({ ok: true }), runRemote: (_head, script) => {
        const p = spawnSync(process.execPath, ['-e', script], { cwd: repo, encoding: 'utf8' });
        return { kind: 'done', rc: p.status ?? 1, stdout: p.stdout, stderr: p.stderr };
      } });
      const lane = extra ? 'PREGATE-RED' : 'PREGATE-GREEN';
      const path = join(root, 'RES', 'evidence', lane, `${pr}-${head.slice(0, 12)}-fake`, 'receipt.json');
      return { result, receipt: JSON.parse(readFileSync(path, 'utf8')) };
    };
    const one = run('101', false); const two = run('102', true);
    const ok = 'rc' in one.result && one.result.rc === 0 && one.receipt.status === 'LIGHT_PASS_NOT_FULL_GATE' && one.receipt.reason === 'FOCUSED_PREEXISTING_ONLY'
      && JSON.stringify(one.receipt.focusedBaseline.newRed) === '[]'
      && JSON.stringify(one.receipt.focusedBaseline.preexisting) === '["src/calc.test.ts > main failure"]'
      && 'rc' in two.result && two.result.rc === 1 && two.receipt.status === 'RED' && two.receipt.failure === 'focused'
      && JSON.stringify(two.receipt.focusedBaseline.newRed) === '["src/calc.test.ts > new failure"]'
      && JSON.stringify(two.receipt.focusedBaseline.preexisting) === '["src/calc.test.ts > main failure"]';
    ctx.recorder.event('focused.baseline', { one: one.receipt.focusedBaseline, two: two.receipt.focusedBaseline, ok });
    return ok ? { ok: true } : { ok: false, reason: 'Focused baseline receipt differs from expected', diff: JSON.stringify({ one, two }) };
  },
}];
