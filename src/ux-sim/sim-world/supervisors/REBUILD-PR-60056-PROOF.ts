// Rebuild evidence for #60056, whose replacement #61210 already landed.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { releaseLoopProcessEnvDiagnostics, simWorldScenarios as original } from './goal-main-types-888f9d10e68e-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const files = ['traffic-prep-node.test.ts', 'unattended-release.test.ts', 'hand-response-node.test.ts'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-60056-PROOF',
  title: 'Recovery: pin the required release-loop NODE_ENV at its boundaries',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'rebuild-60056');
    const dir = join(root, 'scripts/release-loop');
    mkdirSync(dir, { recursive: true });
    const put = (name: string, source: string) => writeFileSync(join(dir, name), source);
    for (const file of files) put(file, "const env: NodeJS.ProcessEnv = { NODE_ENV: 'test' };\n");
    const valid = releaseLoopProcessEnvDiagnostics(root);
    put(files[0]!, 'declare function run(env: NodeJS.ProcessEnv): void; run({});\n');
    const missing = releaseLoopProcessEnvDiagnostics(root);
    put(files[0]!, 'const env: NodeJS.ProcessEnv = { NODE_ENV: 42 };\n');
    const invalid = releaseLoopProcessEnvDiagnostics(root);
    ctx.recorder.event('rebuild-60056.synthetic-boundaries', { valid, missing, invalid });
    if (valid.length !== 0 || missing.length !== 1 || !missing[0]!.includes('NODE_ENV') || invalid.length !== 1 || !invalid[0]!.includes('TS2322')) {
      return simWorldFailure('synthetic ProcessEnv boundaries did not hold', JSON.stringify({ valid, missing, invalid }));
    }
    // Preserve the landed proof's real semantic and focused-test checks as well.
    return original[0]!.run(ctx);
  },
}];
