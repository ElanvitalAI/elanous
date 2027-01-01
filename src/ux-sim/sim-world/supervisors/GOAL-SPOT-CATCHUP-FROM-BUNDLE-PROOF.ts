import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure } from '../types.js';
import { simWorldScenarios as proof } from './SPOT-CATCHUP-FROM-BUNDLE.js';

const root = resolve(import.meta.dir, '../../../..');
const target = 'src/ux-sim/sim-world/supervisors/SPOT-CATCHUP-FROM-BUNDLE.ts';

export const simWorldScenarios = [{ ...proof[0]!, id: 'GOAL-SPOT-CATCHUP-FROM-BUNDLE-PROOF',
  async run(ctx: Parameters<typeof proof[0]['run']>[0]) {
    // Check the actual scene under the Next ProcessEnv declaration that exposed the failure.
    const config = join(ctx.universeRoot, 'spot-typecheck.json');
    writeFileSync(config, JSON.stringify({ extends: join(root, 'tsconfig.pwa-env.json'),
      compilerOptions: { typeRoots: [join(root, 'node_modules/@types'), join(root, 'node_modules')] },
      include: [], files: [join(root, target), join(root, 'types/next-process-env-mirror.d.ts')] }));
    const check = spawnSync(join(root, 'node_modules/.bin/tsgo'), ['--project', config, '--noEmit', '--pretty', 'false'],
      { cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
    if (check.error || check.signal || check.status === null) return simWorldFailure('Spot compiler did not complete', check.error?.message ?? check.signal ?? 'unknown');
    const lines = (check.stdout + check.stderr).trim().split(/\r?\n/).filter(Boolean);
    const own = lines.filter(line => line.startsWith(`${target}(`));
    if (own.length) return simWorldFailure('Spot scene does not typecheck', own.join('\n'));
    const unrelated = lines.filter(line => !/^src\/platform\/wsl-switch-refusal\.ts\(41,116\): error TS2307: Cannot find module 'electron' or its corresponding type declarations\.$/.test(line)
      && !/^src\/platform\/wsl-switch-refusal\.ts\(70,84\): error TS2741: Property 'NODE_ENV' is missing in type '\{ ELANOUS_DESKTOP_SWITCH: string; \}' but required in type 'ProcessEnv'\.$/.test(line));
    if (unrelated.length || (check.status !== 0 && lines.length === 0)) return simWorldFailure('Unexpected compiler failure', unrelated.join('\n') || `compiler exited ${check.status}`);
    ctx.recorder.event('spot-scene.typecheck', { diagnostics: own.length, unrelated: lines });
    return proof[0]!.run(ctx);
  },
}];
