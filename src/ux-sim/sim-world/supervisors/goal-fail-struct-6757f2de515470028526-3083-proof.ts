// FAIL-STRUCT-6757F2DE515470028526-3083 — Recorded server addresses reach readiness without adding policy constants
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { kindOfLine, scanRepoInventory } from '../../../../scripts/ratchets/policy-constants.js';
import { serverAddresses, tailnetIdentity } from '../../../kit/host-readiness/server-address.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SCENE_ID = 'GOAL-FAIL-STRUCT-6757F2DE515470028526-3083-PROOF';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: SCENE_ID,
    title: 'Recorded server addresses reach readiness without adding policy constants',
    async run(ctx) {
      const fleetRoot = join(ctx.universeRoot, 'spot-workers');
      mkdirSync(fleetRoot, { recursive: true });
      writeFileSync(join(fleetRoot, 'fleet.json'), JSON.stringify({
        workers: [
          { host: 'spot-a', tailnetIp: '100.64.0.10' },
          { host: 'spot-a', tailnetIp: '100.64.0.10' },
          { host: 'spot-expired', tailnetIp: '100.64.0.11', endedAt: '2026-12-30T00:00:00.000Z' },
        ],
      }));

      const addresses = serverAddresses(ctx.universeRoot);
      const known = tailnetIdentity(addresses.get('spot-a'), 'stale-name', '100.64.0.10');
      const wrong = tailnetIdentity(addresses.get('spot-a'), 'stale-name', '100.64.0.99');
      const missing = tailnetIdentity(addresses.get('spot-missing'), 'stale-name', '100.64.0.10');
      const source = ctx.readProduct('src/res-graphs/spot-workers.ts');
      const inventory = scanRepoInventory().filter(entry => entry.file === 'src/res-graphs/spot-workers.ts');
      const detectorProbe = kindOfLine('const RETRY_TIMEOUT_MS = 1000;');

      ctx.recorder.event('structural-fix', {
        known,
        wrong,
        missing,
        inventoryCount: inventory.length,
        detectorProbe,
        addressWiring: source.includes('addresses: serverAddresses(d.root)'),
      });
      ctx.recorder.seam('server-addresses', { host: 'spot-a' }, { known, wrong, missing });

      const expected = {
        known: 'ok',
        wrong: 'other_address',
        missing: 'stale-name',
        inventoryCount: 0,
        detectorProbe: 'threshold',
        addressWiring: true,
      } as const;
      const actual = { known, wrong, missing, inventoryCount: inventory.length, detectorProbe, addressWiring: source.includes('addresses: serverAddresses(d.root)') };
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        return simWorldFailure(`expected ${JSON.stringify(expected)} got ${JSON.stringify(actual)}`, 'structural fix regression');
      }
      return { ok: true };
    },
  },
];
