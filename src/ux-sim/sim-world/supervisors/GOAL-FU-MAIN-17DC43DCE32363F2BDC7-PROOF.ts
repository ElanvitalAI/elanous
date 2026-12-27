import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { simWorldScenarios as relayTypecheckProof } from './GOAL-FU-MAIN-B595D708053CDF16059A-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const target = 'src/ux-sim/sim-world/supervisors/GOAL-RELAY-QUOTA-REPLY-FALLBACK-PROOF.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-17DC43DCE32363F2BDC7-PROOF',
  title: 'Relay quota proof compiles with the PWA environment and rejects removal of the repair',
  async run(ctx) {
    // Include the actual Next environment mirror in the compiler program. The shared
    // recovery scene separately removes both literals in memory and checks TS2741.
    const check = spawnSync(resolve(repo, 'node_modules/.bin/tsgo'), [
      '--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck', '--target', 'es2022',
      '--module', 'esnext', '--moduleResolution', 'bundler',
      target, 'types/next-process-env-mirror.d.ts',
    ], { cwd: repo, encoding: 'utf8', timeout: 180_000, maxBuffer: 16 * 1024 * 1024 });
    const output = `${check.stdout ?? ''}\n${check.stderr ?? ''}`;
    const diagnostics = output.split('\n').filter(line => /^.+\(\d+,\d+\): error TS\d+:/.test(line));
    const targetDiagnostics = diagnostics.filter(line => line.includes(target));
    ctx.recorder.event('recovery.pwa-env-typecheck', { status: check.status, signal: check.signal, targetDiagnostics });
    // The imported program has existing diagnostics outside the recorded file.
    // A compiler failure without parseable diagnostics is never treated as green.
    if (check.signal || check.error || (check.status !== 0 && check.status !== 1) ||
        (check.status === 1 && diagnostics.length === 0) || targetDiagnostics.length > 0) {
      return simWorldFailure(`PWA environment typecheck failed: ${check.error?.message ?? ''}\n${output}`, 'pwa-env-typecheck');
    }
    return relayTypecheckProof[0]!.run(ctx);
  },
}];
