import { mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ATELIER-D1-CONNECT-TEST-REALPATH',
    title: 'Packaged Studio connect preserves Codex arguments under a symlinked temp directory',
    async run(ctx) {
      const target = join(ctx.universeRoot, 'private');
      const alias = join(ctx.universeRoot, 'var');
      mkdirSync(target);
      symlinkSync(target, alias, 'junction');

      // E1: the kernel, not the parent process, resolves each symlinked cwd.
      for (const name of ['folders', 'tmp']) {
        const real = join(target, name);
        const link = join(alias, `${name}-link`);
        mkdirSync(real);
        symlinkSync(real, link, 'junction');
        const child = Bun.spawnSync([process.execPath, '-e', 'process.stdout.write(process.cwd())'], { cwd: link });
        const observed = child.stdout.toString();
        const expected = realpathSync(real);
        if (child.exitCode !== 0 || observed !== expected) {
          return simWorldFailure(`Child cwd for ${name} should be ${expected}, observed ${observed} (exit ${child.exitCode}).`);
        }
      }

      // Exercise the actual fixture and its exact persisted argv comparison through the alias.
      const report = join(ctx.universeRoot, 'connect-report.xml');
      const result = Bun.spawnSync([process.execPath, 'test', '--reporter=junit', `--reporter-outfile=${report}`, 'src/kit/studio-mcp/elanous-connect.test.ts'], {
        cwd: resolve(import.meta.dirname, '../../../..'),
        env: { ...process.env, TMPDIR: alias, TMP: alias, TEMP: alias, NO_COLOR: '1' },
      });
      const output = result.stderr.toString() + result.stdout.toString();
      const passed = Number(output.match(/^\s*(\d+) pass$/m)?.[1] ?? 0);
      const junit = result.exitCode === 0 ? readFileSync(report, 'utf8') : '';
      const packagedCase = junit.match(/<testcase\b[^>]*name="packaged process without Bun uses the same executable and arguments as Codex"[^>]*?(?:\/>|>([\s\S]*?)<\/testcase>)/);
      const packaged = output.includes('(pass) packaged process without Bun uses the same executable and arguments as Codex')
        || (packagedCase !== null && !/<(?:failure|error|skipped)\b/.test(packagedCase[1] ?? ''));
      ctx.recorder.event('studio-connect', { exitCode: result.exitCode, passed, packaged });
      // The original 16 tests now also run alongside config symlink coverage.
      if (result.exitCode !== 0 || !packaged || passed < 16 || !/^\s*0 fail$/m.test(output)) {
        return simWorldFailure(`Packaged suite should exit 0 with its case passed, at least 16 passes and 0 failures; observed exit ${result.exitCode}, packaged ${packaged}, passes ${passed}, zero failures ${/^\s*0 fail$/m.test(output)}.\n${output.slice(-2000)}`, 'Expected the packaged case and at least 16 passes with zero failures');
      }
      return { ok: true };
    },
  },
];
