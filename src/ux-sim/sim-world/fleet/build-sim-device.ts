import { checkCapsuleCleanup } from './unchanged-capsule-copy-goes.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadCausePolicy, nameFailures } from '../../../kit/fleet-conductor/failure-causes.js';
import type { GoalOutcome } from '../../../kit/fleet-conductor/execution-yield.js';
import type { SimWorldDeviceDef, SimWorldScenario } from '../types.js';

export interface FleetSimDevice {
  readonly dir: string;
  readonly ledgerPath: string;
  readonly hosts: readonly string[];
}

export const simWorldDevices: readonly SimWorldDeviceDef<FleetSimDevice>[] = [{
  id: 'FLEET',
  title: 'simulated fleet device with conductor ledger and hosts',
  create(ctx) {
    const dir = join(ctx.universeRoot, 'fleet-device');
    const hosts = ['spot-a', 'fixed-b'];
    for (const h of hosts) mkdirSync(join(dir, 'hosts', h), { recursive: true });
    const ledgerPath = join(dir, 'ledger.json');
    writeFileSync(ledgerPath, JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
    return { dir, ledgerPath, hosts };
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-BUILD-SIM-DEVICE', title: 'An unchanged capsule copy goes, and work that was left is named by its cause',
  devices: ['FLEET'],
  async run(ctx) {
    const fleet = ctx.device<FleetSimDevice>('FLEET');
    if (fleet.hosts.length !== 2 || !existsSync(fleet.ledgerPath) || !('goals' in JSON.parse(readFileSync(fleet.ledgerPath, 'utf8')))) {
      return { ok: false, diff: `simulated fleet device incomplete: ${JSON.stringify(fleet)}` };
    }
    const cleanupErrors = checkCapsuleCleanup(join(ctx.universeRoot, 'unchanged-capsule'));
    if (cleanupErrors.length) return { ok: false, diff: cleanupErrors.join(' | ') };
    const rows = [
      { goal: 'NO-PROOF', class: 'no-change', reason: 'gave up with work left: proof scene was never written', wallMin: null, peakRssMb: null, body: 'child-harness' },
      { goal: 'PARTIAL', class: 'no-change', reason: 'gave up with work left: only a part was done', wallMin: null, peakRssMb: null, body: 'child-harness' },
    ] as GoalOutcome[];
    nameFailures(rows, loadCausePolicy());
    if (rows[0]!.cause !== 'missing-proof-evidence') return { ok: false, diff: `missing proof cause: ${rows[0]!.cause}` };
    if (rows[1]!.cause !== 'partial-completion') return { ok: false, diff: `partial completion cause: ${rows[1]!.cause}` };
    return { ok: true };
  },
}];
