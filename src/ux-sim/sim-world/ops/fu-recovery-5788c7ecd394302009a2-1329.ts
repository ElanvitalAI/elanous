// FU-RECOVERY-5788C7ECD394302009A2-1329 — a replacement capsule keeps the origin's explicit pane state after the first capsule fails.
import assert from 'node:assert/strict';
import { loadWorkerProfilePolicy, workerProfiles, type RegistryFacts } from '../../../worker/profile.js';
import type { SimWorldScenario } from '../types.js';

const id = 'FU-RECOVERY-5788C7ECD394302009A2-1329';
const now = Date.UTC(2026, 11, 27, 3, 0, 0);
const row = (over: Partial<RegistryFacts>): RegistryFacts => ({
  id: 'worker-replacement', kind: 'pane-agent', host: 'gcp3', owner: 'HAND-49', parent: null,
  capabilitiesJson: null, actualState: 'working', updatedAt: new Date(now).toISOString(), ...over,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'A replacement after a failed capsule keeps the pane stall decision',
  async run({ recorder }) {
    const policy = loadWorkerProfilePolicy();
    assert.ok(policy);

    // The first capsule has ended. Its failure is retained while the conductor
    // places a replacement in the same hand. The hand pool is the legacy shape:
    // it has no stalled bit, so the deduped pane row must supply the decision.
    const first = workerProfiles({
      now,
      policy,
      hands: [],
      registry: [row({ id: 'worker-first', actualState: 'failed', updatedAt: new Date(now - 60_000).toISOString() })],
    });
    assert.equal(first[0]?.state, 'failed');

    const replacement = workerProfiles({
      now,
      policy,
      hands: [{ seat: 'HAND-49', home: 'OP', state: 'working', host: 'gcp3' }],
      registry: [row({ id: 'worker-replacement', actualState: 'stalled' })],
    });
    assert.deepEqual(replacement[0] && {
      id: replacement[0].id,
      registryId: replacement[0].registryId,
      state: replacement[0].state,
      stalled: replacement[0].stalled,
    }, { id: 'HAND-49', registryId: 'worker-replacement', state: 'stalled', stalled: true });

    recorder.event('replacement-pane-state', { first: first[0]?.state, replacement: replacement[0]?.state, stalled: replacement[0]?.stalled });
    return { ok: true };
  },
}];
