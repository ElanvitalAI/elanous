import { join } from 'node:path';
import { registerOfficeTestMachine } from '../../../kit/test-machines/office-rows.js';
import { openTestMachines } from '../../../kit/test-machines/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CARRIER = 'office-sim';
const SNAPSHOT = 'office-ready';
const NAMES = ['office-sim-1', 'office-sim-2', 'office-sim-3'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLAYBOOK-OFFICE-CLONES-ARE-TEST-MACHINES',
  title: 'Windows office clones register as reservable test machines',
  async run(ctx) {
    const ledgerPath = join(ctx.universeRoot, 'world.jsonl');
    const deps = { ledgerPath };
    const machines = openTestMachines({ root: ctx.universeRoot });
    for (const name of NAMES) registerOfficeTestMachine(CARRIER, name, SNAPSHOT, true, deps);
    registerOfficeTestMachine(CARRIER, NAMES[0]!, SNAPSHOT, true, deps);

    const initial = machines.list();
    if (initial.length !== 3) return simWorldFailure('expected three ready office clones registered as test machines', `observed ${JSON.stringify(initial.map((row) => row.id))}`);
    if (initial.some((row) => row.kind !== 'windows' || row.processor !== 'arm64' || row.carrier !== CARRIER || row.snapshot !== SNAPSHOT || row.entry.prlctl === undefined)) {
      return simWorldFailure('expected Windows arm64 rows with carrier, prlctl, and snapshot', `observed ${JSON.stringify(initial)}`);
    }

    const gaps = machines.round({ [CARRIER]: { reachable: true, vms: NAMES } }, ['windows']);
    if (gaps.length !== 0) return simWorldFailure('expected guardian round to recognize all office clones', `observed ${JSON.stringify(gaps)}`);

    const reservations: Array<{ row: { id: string }; lease: { asker: string } }> = [];
    for (let i = 0; i < NAMES.length; i += 1) {
      const reservation = machines.acquire({ kind: 'windows', purpose: 'review', processor: 'arm64', asker: `playbook-${i + 1}` });
      if (!reservation) return simWorldFailure(`expected playbook-${i + 1} to reserve one ready office clone`, `observed no reservation after ${i} reservations`);
      reservations.push(reservation);
    }
    const fourth = machines.acquire({ kind: 'windows', purpose: 'review', processor: 'arm64', asker: 'playbook-4' });
    if (fourth) return simWorldFailure('expected fourth Windows playbook request to find no free machine', `observed ${JSON.stringify(fourth.row)}`);

    let heldDown = '';
    try {
      registerOfficeTestMachine(CARRIER, NAMES[0]!, SNAPSHOT, false, deps);
    } catch (error) {
      heldDown = String(error);
    }
    if (!heldDown.includes('playbook-1')) return simWorldFailure('expected down to leave a reserved clone and name its holder', `observed ${heldDown || 'no error'}`);
    if (machines.list().length !== 3) return simWorldFailure('expected reserved down to preserve all three rows', `observed ${machines.list().length} rows`);

    machines.release(reservations[1]!.row.id, reservations[1]!.lease.asker);
    registerOfficeTestMachine(CARRIER, NAMES[1]!, SNAPSHOT, false, deps);
    if (machines.list().length !== 2) return simWorldFailure('expected a clone removed in Parallels to leave the test-machine list', `observed ${machines.list().length} rows`);
    registerOfficeTestMachine(CARRIER, NAMES[1]!, SNAPSHOT, true, deps);
    registerOfficeTestMachine(CARRIER, NAMES[1]!, SNAPSHOT, true, deps);
    if (machines.list().length !== 3) return simWorldFailure('expected repeated office up with the same name to remain one row', `observed ${machines.list().length} rows`);

    ctx.recorder.event('playbook.office-clones', { rows: machines.list().length, guardianGaps: gaps.length, fourth: fourth === null });
    return { ok: true };
  },
}];
