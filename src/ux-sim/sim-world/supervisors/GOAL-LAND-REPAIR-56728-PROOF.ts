import assert from 'node:assert/strict';
import { cachedSlotProbe, createTscSlotReserve } from '../../../land-graph/land-checks-remote.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { simWorldScenarios as edgeScenarios } from '../guardian/fu-edge-train-individual-host-slot-reserve.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-LAND-REPAIR-56728-PROOF',
    title: 'PR #56728 changes a product line, handles probe rejection, and passes FU-EDGE-TRAIN-INDIVIDUAL-HOST-SLOT-RESERVE',
    async run(ctx) {
      const facts: ProofFacts = {
        kinds: [['docs', /^docs\/|\.md$/], ['tests', /\.test\.ts$|^src\/ux-sim\/|^scripts\/ratchets\//]],
        extra: /^tests?\//,
        body: '',
        names: ['FU-EDGE-TRAIN-INDIVIDUAL-HOST-SLOT-RESERVE'],
        cells: [{ id: 'FU-EDGE-TRAIN-INDIVIDUAL-HOST-SLOT-RESERVE', kind: 'code', owner: 'GUARDIAN' }],
        exemptKinds: ['measure'],
        exemptIds: /^MAIN-RED-/,
      };
      const sceneFiles = [
        { path: 'src/ux-sim/sim-world/guardian/fu-edge-train-individual-host-slot-reserve.ts', removed: '0' },
        { path: 'src/ux-sim/sim-world/guardian/train-individual-host-slot-reserve.ts', removed: '0' },
        { path: 'src/ux-sim/worlds/expect/guardian/fu-edge-train-individual-host-slot-reserve.json', removed: '0' },
        { path: 'src/ux-sim/worlds/packs/guardian/fu-edge-train-individual-host-slot-reserve.yaml', removed: '0' },
      ];
      // C1: Without a product file, proofOnly refuses; with src/land-graph/land-checks-remote.ts, it passes.
      const refused = proofOnly(sceneFiles, facts);
      assert.ok(refused?.reason.startsWith('proof only: FU-EDGE-TRAIN-INDIVIDUAL-HOST-SLOT-RESERVE'));
      const repaired = proofOnly([...sceneFiles, { path: 'src/land-graph/land-checks-remote.ts', removed: '0' }], facts);
      assert.equal(repaired, null);

      // E1: Probe rejection on one host falls through to the next and recovers without caching the rejection.
      let spot0Ok = false;
      const slots = {
        memReserveGb: 16, memReserveGateSpotGb: 8, boxGb: 24,
        ratchetPerHost: 1, ratchetInstallSec: 300,
        memGb: { gates: 4, ratchet: 9, tsc: 9, isolation: 3 },
        waitSec: 120, pollSec: 15, probeCacheSec: 60,
      };
      const kb = (gb: number) => Math.round(gb * 1048576);
      const probe = cachedSlotProbe(async (host) => {
        if (host === 'spot-0' && !spot0Ok) throw new Error('ssh transport error');
        return { status: 0, stdout: `${kb(64)}\n${kb(60)}\n0\n0\n` };
      }, 60);
      const reserve = createTscSlotReserve({ probe, slots, hostKind: () => 'gate-spot' });
      const fallback = await reserve.acquire(['spot-0', 'spot-1'], { timeoutMs: 100 });
      assert.equal(fallback.ok, true);
      if (fallback.ok) {
        assert.equal(fallback.host, 'spot-1');
        fallback.release();
      }
      assert.deepEqual(await reserve.acquire(['spot-0'], { timeoutMs: 100 }), { ok: false, reason: 'unmeasured' });
      spot0Ok = true;
      const recovered = await reserve.acquire(['spot-0'], { timeoutMs: 100 });
      assert.equal(recovered.ok, true);
      if (recovered.ok) {
        assert.equal(recovered.host, 'spot-0');
        recovered.release();
      }

      // U1: Existing FU-EDGE-TRAIN-INDIVIDUAL-HOST-SLOT-RESERVE scene passes.
      const edgeRes = await edgeScenarios[0]!.run(ctx);
      assert.equal(edgeRes.ok, true);
      return { ok: true };
    },
  },
];
