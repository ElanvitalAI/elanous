import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { publishPregates } from '../../resource-opt/pregate-reservations.js';
import { spotWorld } from '../../ux-sim/sim-world/fleet/guardian-spot-workers.js';
import type { DoorFactory } from './doors.js';

// Only transport is synthetic: every observation walks the shipped Guardian graph from its entry.
// Observations and the single treatment are retained in the chaos ledger; failed convergence remains a Guardian gap.
export const spotOscillationDoor: DoorFactory = async (root, inject, t0) => {
  const mode = inject.history !== undefined ? 'history' : String(inject.case ?? 'scheduled');
  if (!['scheduled', 'duplicate', 'stale', 'history'].includes(mode)) throw Error('Unknown spot oscillation case');
  const history = Array.isArray(inject.history) && inject.history.every((value): value is number => value === 0 || value === 1) ? inject.history : null;
  const oscillating = mode === 'history' && history !== null && history.length >= 5 && history.every((value, index) => index === 0 || value !== history[index - 1]);
  if (mode === 'history' && history === null) throw Error('History spot oscillation case needs a binary history');
  mkdirSync(join(root, 'chaos'), { recursive: true });
  const isolated = mkdtempSync(join(root, 'chaos', 'spot-oscillation-'));
  const w = spotWorld(isolated, { now: t0, gateMinutes: 5, stageSlots: () => ({ stages: { pregate: { queueDepth: 0 } } }) });
  w.setPressure(false);
  const heads = Array.from({ length: 6 }, (_, i) => ({ pr: i + 1, head: (i + 1).toString(16).padStart(40, '0') }));
  const launches = () => w.calls.filter(c => c.startsWith('launch:')).length;
  let observations = 0;
  let clean = true;
  try {
    if (mode === 'stale') {
      const expired = new Date(+t0 - (w.deps().policy.demand.reservationGraceMin + 1) * 60_000);
      publishPregates(w.root, heads, expired, 'scheduled');
      await w.walk('guardian-spot-workers');
      clean = launches() === 0;
    }
    if (mode !== 'history' || oscillating) {
      publishPregates(w.root, mode === 'duplicate' ? [...heads, ...heads] : heads, t0, 'scheduled');
      if (mode === 'duplicate') publishPregates(w.root, heads, t0, 'deferred');
    }
  } catch (error) {
    w.restoreEnv(); rmSync(isolated, { recursive: true, force: true }); throw error;
  }
  return {
    memoryFiles: [],
    async tick(_t, now) {
      w.tick((+now - +w.now) / 60_000);
      await w.walk('guardian-spot-workers');
      observations++;
      const demand = JSON.parse(readFileSync(join(w.root, 'spot-workers/facts.json'), 'utf8')).demand;
      const ready = w.fleet().workers.filter(row => row.state === 'ready').length;
      clean &&= demand?.reservedWorkers === 1 && ready === 1 && launches() === 1;
      return { detected: demand?.reservedWorkers === 1 ? 'GUARDIAN' : null,
        healed: clean && observations >= 2 ? 'GUARDIAN' : null,
        note: `${mode}: reserved=${demand?.reservedWorkers ?? 0}, ready=${ready}, launches=${launches()}, observations=${observations}, stable=${clean}` };
    },
    rollback() { w.restoreEnv(); rmSync(isolated, { recursive: true, force: true }); },
  };
};
