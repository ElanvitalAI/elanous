import { readFileSync } from 'node:fs';
import type { SimWorldScenario } from '../types.js';

const CELL = 'CHAIN-CUT-UX-SIM-WORLD-5';
const shim = new URL('../../git-push-timeout-partial-outcome-remote-verify.ts', import.meta.url);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Confirm the push-timeout fault device has no eager world dependency',
  async run({ recorder }) {
    // The fault device generates a shell script from literals. Keep its module
    // dependency-free. The focused Git CLI test exercises ls-remote separately.
    const imports = new Bun.Transpiler({ loader: 'ts' })
      .scanImports(readFileSync(shim, 'utf8'));
    const eagerDependencies = imports
      .filter(({ kind }) => kind === 'import-statement' || kind === 'require-call')
      .map(({ path }) => path);
    const pass = eagerDependencies.length === 0;
    recorder.event('done-when', { cell: CELL, synthetic: true, pass, eagerDependencies });
    return pass
      ? { ok: true }
      : { ok: false, diff: `Unexpected eager fault-device dependencies: ${eagerDependencies.join(', ')}` };
  },
}];
