import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-76657DC9DBFD5DAB33199FDE-PROOF',
  title: 'NUMGUARD checks diff limits and exception ledgers',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'numguard-proof');
    mkdirSync(root, { recursive: true });
    const run = (cmd: string[], cwd = root) => {
      const env = { ...process.env, ELANOUS_GATE_BASE_SHA: '' };
      return Bun.spawnSync(cmd, { cwd, env, stdout: 'pipe', stderr: 'pipe' });
    };
    const checked = (cmd: string[], cwd = root) => {
      const result = run(cmd, cwd);
      if (result.exitCode !== 0) throw new Error(`${cmd[0]} failed: ${result.stderr.toString()}`);
    };
    try {
      // Copy the real gate and its dependencies into an isolated repository, never the caller's worktree.
      const archive = run(['sh', '-c', 'git archive HEAD | tar -x -C "$1"', 'sh', root], process.cwd());
      if (archive.exitCode !== 0) throw new Error(`archive failed: ${archive.stderr.toString()}`);
      symlinkSync(join(process.cwd(), 'node_modules'), join(root, 'node_modules'));
      checked(['git', 'init', '-q']);
      checked(['git', 'config', 'user.name', 'SimKit']);
      checked(['git', 'config', 'user.email', 'sim@example.invalid']);
      writeFileSync(join(root, 'test/numguard-proof.test.ts'), 'export const unrelated = false;\n');
      checked(['git', 'add', '-A']);
      checked(['git', 'commit', '-qm', 'baseline']);
      writeFileSync(join(root, 'test/numguard-proof.test.ts'), 'export const unrelated = true;\n');
      const gate = () => {
        const result = run(['bun', 'test', 'test/rules-contract.test.ts', '-t', 'NUMGUARD — diff 상한과 src/apps/scripts/test 전체 예외 원장을 검사한다']);
        return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
      };
      const clean = gate();
      if (clean.code !== 0) return simWorldFailure(`clean gate failed: ${clean.output}`, 'clean gate');
      const fixture = join(root, 'test/numguard-proof.test.ts');
      writeFileSync(fixture, 'export const unrelated = true;\nexpect(count).toBeLessThan(100);\n');
      const bound = gate();
      if (bound.code === 0 || !bound.output.includes('numeric-bound: expect(count).toBeLessThan(100);'))
        return simWorldFailure(`diff violation not rejected: ${bound.output}`, 'diff upper limit');
      writeFileSync(fixture, 'export const unrelated = true;\n');
      for (const directory of ['src', 'apps', 'scripts', 'test']) {
        const path = join(root, directory, 'numguard-proof-ledger.ts');
        writeFileSync(path, 'const EXCEPTIONS = { missing: true };\n');
        const result = gate();
        rmSync(path);
        if (result.code === 0 || !result.output.includes(`${directory}/numguard-proof-ledger.ts: exception-expiry:missing: true`))
          return simWorldFailure(`${directory} ledger not rejected: ${result.output}`, 'exception ledger');
      }
      const after = gate();
      if (after.code !== 0 || readFileSync(fixture, 'utf8') !== 'export const unrelated = true;\n')
        return simWorldFailure(`unrelated change or recovered gate: ${after.output}`, 'unrelated change');
      ctx.recorder.event('numguard.checked', { clean: clean.code, diffRejected: true, ledgers: ['src', 'apps', 'scripts', 'test'], recovered: after.code });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
