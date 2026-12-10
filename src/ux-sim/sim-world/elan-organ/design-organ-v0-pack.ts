// DESIGN-ORGAN-V0-3 — Per-slug design organ scene loads without a shared index.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import { loadSimWorldPack } from '../kernel.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const PACK_ROOT = join(REPO, 'src/ux-sim/worlds');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESIGN-ORGAN-V0-PACK',
    title: 'Per-slug design organ scene loads without a shared index',
    async run(ctx) {
      const ref = resolveSimKitPackRef('elan-organ/design-organ-v0', { packRoot: PACK_ROOT });
      const pack = loadSimWorldPack('elan-organ', PACK_ROOT);
      const matched = pack.scenarios.find((row) => row.id === 'DESIGN-ORGAN-V0');
      const actual = {
        world: ref.world,
        kind: ref.kind,
        scenes: ref.scenes,
        hasSharedMonolithicIndex: existsSync(join(PACK_ROOT, 'sim-world-elan-organ.yaml')),
        registeredModule: matched?.module ?? null,
      };
      const expected = {
        world: 'elan-organ',
        kind: 'shard',
        scenes: ['DESIGN-ORGAN-V0'],
        hasSharedMonolithicIndex: false,
        registeredModule: 'src/ux-sim/sim-world/elan-organ/design-organ-v0.ts',
      };

      ctx.recorder.event('elan-organ.design-organ-v0-pack', actual);
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        tasks: 2,
        completed: 2,
        hints: 0,
        calls: 2,
        timeMs: 8,
      });

      return isDeepStrictEqual(actual, expected)
        ? { ok: true }
        : {
            ok: false,
            reason: 'design-organ-v0-pack-mismatch',
            diff: `expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`,
          };
    },
  },
];
