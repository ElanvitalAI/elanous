import { mkdirSync, symlinkSync } from 'node:fs';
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

      // Exercise the actual fixture and its exact persisted argv comparison through the alias.
      const result = Bun.spawnSync([process.execPath, 'test', 'src/kit/studio-mcp/elanous-connect.test.ts'], {
        cwd: resolve(import.meta.dirname, '../../../..'),
        env: { ...process.env, TMPDIR: alias, TMP: alias, TEMP: alias, NO_COLOR: '1' },
      });
      const output = result.stderr.toString() + result.stdout.toString();
      const passed = Number(output.match(/^\s*(\d+) pass$/m)?.[1] ?? 0);
      const packaged = output.includes('(pass) packaged process without Bun uses the same executable and arguments as Codex');
      ctx.recorder.event('studio-connect', { exitCode: result.exitCode, passed, packaged });
      // The original 16 tests now also run alongside config symlink coverage.
      if (result.exitCode !== 0 || !packaged || passed < 16 || !/^\s*0 fail$/m.test(output)) {
        return simWorldFailure(output.slice(-2000), 'Expected the packaged case and at least 16 passes with zero failures');
      }
      return { ok: true };
    },
  },
];
