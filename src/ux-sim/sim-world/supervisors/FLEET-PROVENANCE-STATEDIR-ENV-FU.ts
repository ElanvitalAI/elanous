// Regression: an inherited state root is not proof that a different config root is derived.
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capsuleProvenance } from '../../../worker/fleet-capsule-brain.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-PROVENANCE-STATEDIR-ENV-FU',
  title: 'An inherited state root must match the capsule config root',
  async run(ctx) {
    const scratch = mkdtempSync(join(tmpdir(), 'fleet-provenance-'));
    try {
      const configDir = join(scratch, 'config', '.elanous-test');
      const other = join(scratch, 'other', '.elanous-test');
      mkdirSync(configDir, { recursive: true });
      mkdirSync(other, { recursive: true });
      const env = {
        NODE_ENV: 'test' as const,
        ELANOUS_HARNESS_ENTRANCE: 'fleet-child-harness',
        ELANOUS_LLM_MODEL: 'hq:synthetic',
        ELANOUS_LLM_PROVIDER: 'hq-relay',
        ELANOUS_BRAIN_RELAY_URL: 'https://synthetic.invalid/relay',
        ELANOUS_STATE_DIR: other,
        ELANOUS_STATE_DIR_SOURCE: undefined,
      };
      const different = capsuleProvenance({ stage: 'implement', env, configDir, stateDir: undefined });
      if (different) return { ok: false, diff: 'different inherited state root was classified as derived' };
      const matching = capsuleProvenance({ stage: 'implement', env: { ...env, ELANOUS_STATE_DIR: configDir }, configDir, stateDir: undefined });
      if (matching?.root !== configDir) return { ok: false, diff: 'matching inherited state root was not restored as the config root' };
      ctx.recorder.event('supervisors.fleet-provenance-state-dir-env', { differentRejected: true, matchingAccepted: true });
      return { ok: true };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
}];
