import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as desktop } from '../desktop/VOICE-WITHOUT-A-LOCAL-ENGINE-SAYS-TYPE.js';
import { simWorldScenarios as graph } from '../graph/play-shows-a-message-without-sending.js';

const repo = resolve(import.meta.dir, '../../../..');
const files = [
  'src/ux-sim/sim-world/desktop/VOICE-WITHOUT-A-LOCAL-ENGINE-SAYS-TYPE.ts',
  'src/ux-sim/sim-world/graph/play-shows-a-message-without-sending.ts',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-C21CE2BB3E7E-PROOF',
  title: 'Scenario failures retain required type contracts',
  async run(ctx) {
    const result = spawnSync(join(repo, 'node_modules/.bin/tsgo'), [
      '--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck', '--target', 'es2022',
      '--module', 'esnext', '--moduleResolution', 'bundler', '--jsx', 'react-jsx', '--types', 'bun-types', ...files,
    ], { cwd: repo, encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    if (result.error || result.signal || (result.status !== 0 && result.status !== 1))
      return simWorldFailure(`Compiler did not complete: ${JSON.stringify({ status: result.status, signal: result.signal, error: result.error?.message })}`, 'compiler-failed');
    const diagnostics = output.split('\n').filter(line => /error TS\d+/.test(line));
    if (result.status === 1 && diagnostics.length === 0)
      return simWorldFailure(`Compiler failed without a TypeScript diagnostic: ${output}`, 'compiler-failed');
    const targetErrors = diagnostics.filter(line => files.some(file => line.startsWith(`${file}(`)));
    ctx.recorder.event('types.diagnostics', { targetErrors, otherErrors: diagnostics.filter(line => !targetErrors.includes(line)) });
    if (targetErrors.length !== 0) return simWorldFailure(targetErrors.join('\n'), 'target-type-errors');
    for (const [name, scene] of [['desktop', desktop[0]], ['graph', graph[0]]] as const) {
      if (!scene) return simWorldFailure(`Missing ${name} scenario`, 'missing-scenario');
      const outcome = await scene.run(ctx);
      if (!outcome.ok) return simWorldFailure(`${name}: ${outcome.diff}`, outcome.reason);
      ctx.recorder.event('types.real-scenario', { name, ok: true });
    }
    return { ok: true };
  },
}];
