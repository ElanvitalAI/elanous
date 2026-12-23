import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileSlotPorts, loadTscRadiusPolicy, withTscSlot } from '../../../kit/tsc-radius/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'B9-SLOT-LEDGER-COUNTS-UNKNOWN-KINDS-1',
  title: 'Unknown live reservations count and survive, dead ones are reclaimed',
  async run(ctx) {
    const policy = loadTscRadiusPolicy();
    policy.slots.dir = join(ctx.universeRoot, 'slots');
    const ports = fileSlotPorts(policy.slots, () => {}, true);
    ports.memory = () => ({ totalGb: 100, availableGb: 100 });
    const ledger = join(policy.slots.dir, 'ledger.json');
    const dead = spawnSync(process.execPath, ['-e', ''], { timeout: 5000 });
    if (dead.status !== 0 || !dead.pid) return { ok: false, diff: 'Could not create a dead process fixture' };
    const live = { id: 'future-live', pid: process.pid, kind: 'future-kind', gb: 70, owner: 'future', startedAt: Date.now(), retainOnOwnerDeath: true, extra: { version: 2 } };
    const gone = { ...live, id: 'future-dead', pid: dead.pid };
    writeFileSync(ledger, JSON.stringify([live, gone]));
    const run = (gb: number) => withTscSlot('affected', 'scene', () => JSON.parse(readFileSync(ledger, 'utf8')) as unknown[], () => {}, 'tsc', 0, { policy, ports, reservationGb: gb });
    const refused = run(40);
    const afterRefusal = JSON.parse(readFileSync(ledger, 'utf8'));
    const during = run(1);
    const afterRelease = JSON.parse(readFileSync(ledger, 'utf8'));
    const ok = !Array.isArray(refused) && typeof refused === 'object' && refused !== null && 'refused' in refused && String(refused.refused).includes('ledger full')
      && JSON.stringify(afterRefusal) === JSON.stringify([live])
      && Array.isArray(during) && during.length === 2 && JSON.stringify(during[0]) === JSON.stringify(live)
      && JSON.stringify(afterRelease) === JSON.stringify([live]);
    ctx.recorder.event('unknown-slot', { refused, afterRefusal, during, afterRelease });
    return ok ? { ok: true } : { ok: false, diff: 'Unknown reservation was rejected, lost, or not counted' };
  },
}];
