import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as refusalScenes } from './HQ-REFUSAL-STAYS-FREE.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const id = 'CAUSE-ELSEWHERE-9A1A38A335';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'The HQ refusal scene runs and its child process typechecks with Next environment types',
  async run(ctx) {
    const source = readFileSync(join(repo, 'src/ux-sim/sim-world/supervisors/HQ-REFUSAL-STAYS-FREE.ts'), 'utf8');
    const lines = source.split('\n');
    const start = lines.findIndex(line => line.includes('const child = spawn(process.execPath'));
    if (start < 0 || !lines[start + 1]?.includes('child.stdout') || !lines[start + 2]?.includes("child.on('close'")) return simWorldFailure('The real spawn and stream operations were not found', id);
    const scratch = join(ctx.universeRoot, 'typecheck');
    mkdirSync(scratch, { recursive: true });
    symlinkSync(join(repo, 'node_modules'), join(scratch, 'node_modules'), 'dir');
    const fixture = join(scratch, 'call.ts');
    writeFileSync(fixture, `import { spawn } from 'node:child_process';\nimport { join } from 'node:path';\ndeclare const root: string, REPO: string, bin: string, home: string, state: string;\nasync function run() {\n${lines.slice(start, start + 3).join('\n')}\n}\n`);
    // source: 내부 문서 `SIMKIT` §4 — isolate compiler scratch inside the universe.
    const result = spawnSync(process.execPath, [join(repo, 'node_modules/typescript/bin/tsc'), '--noEmit', '--pretty', 'false', '--strict', '--skipLibCheck', '--target', 'ES2022', '--module', 'ESNext', '--moduleResolution', 'bundler', '--types', 'bun-types', join(repo, 'types/next-process-env-mirror.d.ts'), fixture], { cwd: scratch, encoding: 'utf8' });
    if (result.status !== 0 || result.error) return simWorldFailure(`C1: the real spawn call does not typecheck: ${result.stdout}\n${result.stderr}\n${result.error ?? ''}`, id);
    if (refusalScenes.length !== 3) return simWorldFailure('The existing refusal pack must retain its three cases', id);
    for (const scene of refusalScenes) {
      const outcome = await scene.run(ctx);
      if (!outcome.ok) return simWorldFailure(`Existing case ${scene.id} failed: ${JSON.stringify(outcome)}`, id);
    }
    ctx.recorder.event('cause-elsewhere.verified', { typecheck: 'pass', existingCases: 3 });
    return { ok: true };
  },
}];
