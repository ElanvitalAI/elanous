import assert from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { runChain } from './capsule-e2e-chain.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-E2E-INTEGRATION-SCENE',
  title: 'Fleet implement and repair capsules reach harvest or halt at the first failed stage',
  // The worker always runs si-pipeline and asserts its graph walk.
  engines: ['graph'],
  async run(ctx) {
    // runChain checks stage, downstream calls, Git refs, PR and ledger per capsule.
    // Pin coverage separately so dropping a case from its queue also fails this scene.
    const outcomes: Record<string, string> = {};
    await runChain(ctx.universeRoot, (name, reason) => {
      ctx.recorder.event(name, { reason });
      outcomes[name] = reason;
    });
    assert.deepEqual(outcomes, {
      'bash-implement': 'ok',
      'zsh-implement': 'ok',
      'bash-repair': 'ok',
      'zsh-repair': 'ok',
      'bash-symlink': 'ok',
      'bash-pty': 'ok',
      'bash-freeze': 'place/claim-freeze',
      'bash-unknown': 'place/brain-unresolved',
      'bash-shell': 'host/shell-env-missing',
      'bash-repo': 'host/workrepo-missing',
      'bash-mismatch': 'host/workrepo-mismatch',
      'bash-entrance': 'launch/entrance-missing',
      'bash-relay': 'brain/relay-unreachable',
      'bash-unchanged': 'implement/tool-budget-no-change',
      'bash-heap': 'verify/tsc-crash',
      'bash-killed': 'harvest/connection-closed',
    });
    return { ok: true };
  },
}];
