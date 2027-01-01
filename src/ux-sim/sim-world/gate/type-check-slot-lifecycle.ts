import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileSlotPorts, loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import { withTypeCheckSlot } from '../../simkit/type-check-slot.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TYPE-CHECK-SLOT-LIFECYCLE',
  title: 'Type-check places are bounded and released',
  async run(ctx) {
    const policy = { ...loadTscRadiusPolicy().slots, dir: join(ctx.universeRoot, 'type-check-slots'), pollSec: 0.01 };
    const ports = fileSlotPorts(policy, () => {}, true);
    ports.memory = () => ({ totalGb: 64, availableGb: 64 });
    ports.cores = () => 16;
    const options = { owner: 'sim', waitMs: 20, policy, ports };
    const ledger = join(policy.dir, 'ledger.json');
    let occupied = false;
    const first = await withTypeCheckSlot(async () => {
      occupied = JSON.parse(readFileSync(ledger, 'utf8')).length === 1;
      const denied = await withTypeCheckSlot(async () => 'should not run', { ...options, owner: 'second' });
      return denied;
    }, options);
    if (!occupied || first.status !== 'measured' || first.value.status !== 'not-measured' || first.value.reason !== 'not measured: no room for a type check' || first.value.waitedMs < 20) return { ok: false, diff: 'Expected an occupied ledger and a not-measured refusal' };
    try { await withTypeCheckSlot(async () => { throw new Error('stopped'); }, options); } catch (e) { if (!(e instanceof Error) || e.message !== 'stopped') throw e; }
    const next = await withTypeCheckSlot(async () => 'next started', options);
    if (next.status !== 'measured' || next.value !== 'next started' || JSON.parse(readFileSync(ledger, 'utf8')).length !== 0) return { ok: false, diff: 'Expected the next check to start after early termination and release' };
    writeFileSync(ledger, 'broken');
    let failed = false;
    try { await withTypeCheckSlot(async () => 'unexpected', options); } catch { failed = true; }
    if (!failed) return { ok: false, diff: 'Expected a broken ledger to fail closed' };
    ctx.recorder.event('slot-lifecycle', { occupied, refusal: first.value.reason, next: next.value, failed });
    return { ok: true };
  },
}];
