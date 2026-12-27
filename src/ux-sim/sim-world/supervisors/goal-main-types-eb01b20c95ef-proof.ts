// MAIN-TYPES-EB01B20C95EF: independent compiler checks for each reported diagnostic,
// plus the real receipt collector path in a fake filesystem universe.
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { simWorldScenarios as judge } from '../judge/judge-collect-changed-only.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const targets = [
  { file: 'src/ux-sim/sim-world/desktop/rtcu-print-korean-windows.ts', code: 'TS2367', text: "types '0' and '1'" },
  { file: 'src/ux-sim/sim-world/fleet/unnamed-cause-needs-no-answer.ts', code: 'TS2367', text: "types '1' and '2'" },
  { file: 'src/ux-sim/sim-world/judge/judge-collect-real-files.ts', code: 'TS2322', text: 'PregateReceipt' },
  { file: 'src/ux-sim/sim-world/supervisors/GOAL-HOST-ROOM-HEALS-PROOF.ts', code: 'TS2339', text: "Property 'actor'" },
] as const;

type Check = (typeof targets)[number];
function matchingDiagnostics(target: Check): string[] {
  const result = spawnSync(join(root, 'node_modules/.bin/tsgo'), [
    '--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck', '--target', 'es2022',
    '--module', 'esnext', '--moduleResolution', 'bundler', '--types', 'bun-types', target.file,
  ], { cwd: root, encoding: 'utf8', timeout: 180_000 });
  return `${result.stdout ?? ''}\n${result.stderr ?? ''}`.split('\n')
    .filter(line => line.includes(target.file) && line.includes(target.code) && line.includes(target.text));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-EB01B20C95EF-PROOF',
  title: 'Main type-error repairs stay green on the real receipt collector path',
  async run(ctx) {
    for (const target of targets) {
      const found = matchingDiagnostics(target);
      if (found.length) return simWorldFailure(`${target.file} still reports ${target.code}: ${found.join('\n')}`);
      ctx.recorder.event('main-types.diagnostic', { file: target.file, code: target.code, errors: 0 });
    }
    const result = await judge[0]!.run(ctx);
    if (!result.ok) return simWorldFailure(`JUDGE-COLLECT-CHANGED-ONLY: ${result.diff ?? 'scene returned not-ok'}`);
    ctx.recorder.event('main-types.repaired', {
      diagnostics: targets.map(target => ({ file: target.file, code: target.code, errors: 0 })),
      realPath: 'judge receipt collection over fake filesystem devices',
    });
    return { ok: true };
  },
}];
