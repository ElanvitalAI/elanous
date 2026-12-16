import assert from 'node:assert/strict';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { liveDeps as conductorDeps, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import { liveDeps as spotDeps } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RED-RECEIPT-PATH-RATCHET',
  title: 'Spot and conductor read the original pregate receipt directories',
  async run(ctx) {
    const seatState = resolve(ctx.universeRoot, 'seat');
    const stateRoot = resolve(ctx.universeRoot, 'state');
    const input = { vars: { seatState, stateRoot } };
    const spot = spotDeps({ input });
    const policy = loadFleetConductorPolicy();
    // Keep even a failed local lookup inside the test universe.
    const { ports } = conductorDeps({ input }, { policy: {
      ...policy, placement: { ...policy.placement, sshArgv: [join(stateRoot, 'no-ssh')] },
    } });
    assert.deepEqual(spot.receiptDirs!(), []);
    assert.equal(spot.gateMinutes!(), null);
    assert.equal(ports.pregateRedEvidence!(7, 'fixture', 'receipt.json'), null);

    const green = join(seatState, 'RES', 'evidence', 'PREGATE-GREEN');
    const red = join(seatState, 'RES', 'evidence', 'PREGATE-RED');
    assert.equal(pregateLaneDir('PREGATE-GREEN', seatState), green);
    assert.equal(pregateLaneDir('PREGATE-RED', seatState), red);
    const kept = join(red, '7-red');
    const logs = join(stateRoot, 'loop-agents', 'fleet-conductor', 'pregate');
    mkdirSync(join(green, '8-green'), { recursive: true });
    mkdirSync(kept, { recursive: true });
    mkdirSync(logs, { recursive: true });
    writeFileSync(join(green, '8-green', 'SUMMARY.json'), '{"minutes":3}');
    writeFileSync(join(kept, 'SUMMARY.json'), '{"minutes":9}');
    const archive = new Bun.Archive({ 'receipt.json': '{"pr":7}', 'focused.raw': 'failure' });
    writeFileSync(join(kept, 'red.tar'), await archive.bytes());
    writeFileSync(join(logs, '7.log'), `PREGATE_RED_KEPT ${kept}\n`);

    // Distinct directory times catch swapped rows and accidental SUMMARY.json stats.
    utimesSync(join(green, '8-green'), 1_700_000_000, 1_700_000_000);
    utimesSync(kept, 1_700_000_100, 1_700_000_100);
    const rows = spot.receiptDirs!();
    assert.deepEqual(rows, [
      { name: '8-green', mtimeMs: 1_700_000_000_000 },
      { name: '7-red', mtimeMs: 1_700_000_100_000 },
    ]);
    const minutes = spot.gateMinutes!();
    assert.equal(minutes, 3);
    const evidence = ports.pregateRedEvidence!(7, 'fixture', 'receipt.json');
    assert.deepEqual(evidence, { receipt: '{"pr":7}', focused: 'failure' });
    ctx.recorder.event('pregate.receipts', { rows, minutes, receipt: evidence.receipt });
    return { ok: true };
  },
}];
