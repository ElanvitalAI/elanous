// Gateway receipts are interpreted at the same ticket door used by HQ shipping.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildShipInput, loadFleetConductorPolicy, readLedger, takeShipTicketsFromLedger, type ConductorDeps, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const start = '5b7ad5e2b1db0000000000000000000000000000';
const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const tip = 'dddddddddddddddddddddddddddddddddddddddd';
const wrong = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
const at = '2026-12-31T04:00:00.000Z';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-D4AA7945-24761-1-PROOF',
  title: 'Gateway shipment receipts keep their verified starting pin',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const cases = [
      { name: 'capsule', summary: `CAPSULE_SHIP branch=fleet/part-42 head=${tip} original=${start}`, valid: true },
      { name: 'missing', summary: `CAPSULE_SHIP branch=fleet/part-42 head=${tip}`, valid: false },
      { name: 'different', summary: `CAPSULE_SHIP branch=fleet/part-42 head=${tip} original=${wrong}`, valid: false },
      { name: 'gateway', summary: `CAPSULE_SHIP branch=fleet/part-42 base=${start} tip=${tip}`, valid: true },
      { name: 'gateway-mismatch', summary: `CAPSULE_SHIP branch=fleet/part-42 base=${wrong} tip=${tip}`, valid: false },
      { name: 'head-mismatch', summary: `CAPSULE_SHIP branch=fleet/part-42 head=${tip} original=${start}`, valid: false },
      { name: 'metadata-missing', summary: `CAPSULE_SHIP branch=fleet/part-42 head=${tip} original=${start}`, valid: false },
    ];
    for (const c of cases) {
      const ledger: Ledger = {
        pregates: {},
        goals: { 'LAND-REPAIR-42': { id: 'LAND-REPAIR-42', title: 'Repair PR #42', version: '0.5.2', kind: 'land-repair', world: 'fleet', priority: 'P0', done: 'PR #42 passes', route: 'goal', why: '', status: 'ship', attempts: 0, at, triedHosts: [], batch: 'b1', summary: c.summary, ship: { host: 'spot-1', branch: 'fleet/part-42', tries: 0 } } },
        batches: { b1: { id: 'b1', host: 'spot-1', goals: ['LAND-REPAIR-42'], at, state: 'harvested', account: null, gateway: true, ...(c.name === 'metadata-missing' ? {} : { gatewayRepair: { pr: 42, branch: 'fleet/part-42', head, start } }), repairHeads: { 'LAND-REPAIR-42': c.name === 'head-mismatch' ? wrong : head } } },
      };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
      const d: ConductorDeps = { dir, now: new Date(at), runId: 'sim', policy: loadFleetConductorPolicy(), ports: {} as ConductorPorts };
      const job = takeShipTicketsFromLedger(d, readLedger({ dir }))[0];
      if (!job || job.invalid !== !c.valid) return simWorldFailure(`${c.name}: unexpected ticket: ${job?.invalidReason ?? 'missing'}`, `${c.name}: unexpected ticket`);
      if (c.valid && job.pinTip !== 'dddddddddddddddddddddddddddddddddddddddd') return simWorldFailure(`${c.name}: wrong tip`, `${c.name}: wrong tip`);
      if (!c.valid) {
        const expected = c.name === 'head-mismatch' ? 'recorded repair head differs' : c.name === 'metadata-missing' ? 'repair metadata is missing' : 'starting pin differs';
        const built = buildShipInput(d, job);
        if (!job.invalidReason?.includes(expected) || built.ok) return simWorldFailure(`${c.name}: refusal missing ${expected}`, `${c.name}: refusal missing`);
      }
      ctx.recorder.event('receipt-ticket', { name: c.name, invalid: job.invalid, tip: job.pinTip });
    }
    return { ok: true };
  },
}];
