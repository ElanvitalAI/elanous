import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, listChecklist, setItem, setWriterIf, swapOwnerIf } from '../../../release-loop/checklist.js';
import { loadIncidentPolicy, readIncidents } from '../../../kit/incident/index.js';
import { loadPullPolicy } from '../../../kit/work-pull/index.js';
import { inMemoryLearningStore } from '../../../kit/work-pull/stimulus-learning.js';
import { detectSupplyHoles, syncSupplyHoleIncidents } from '../../../kit/work-pull/stimulus-incident.js';
import { workNext, type BoardCell } from '../../../steward/space/work-next.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-353F1D8333BD82573BAA-REST-OPEN',
  title: 'Reinforcement claims a supply hole and resolves its clocked incident',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'stimulus-state');
    mkdirSync(stateRoot, { recursive: true });
    setElanousConfigDir(stateRoot);
    try {
      const now = Date.parse('2026-11-30T14:00:00.000Z');
      const version = '9.9.4';
      const policy = loadPullPolicy();
      assert.ok(policy.stimulus);
      const incidentPolicy = loadIncidentPolicy().policy;
      assert.ok(incidentPolicy);
      const io = { stateRoot, policy: incidentPolicy, notify: () => {} };
      const learning = inMemoryLearningStore();
      addItem(version, { id: 'SPECIAL-1', title: 'specialized unclaimed cell', priority: 'P1', doneCriterion: 'done' });
      setItem(version, 'SPECIAL-1', { owner: 'OP' }, 'OP');
      const aged = (): BoardCell => ({ ...listChecklist(version).items[0]!, updatedAt: '2026-11-30T12:45:00.000Z' });
      const coordinator = (seat: string) => seat === 'OP' || seat === 'TC';
      const pull = () => workNext('TC-1', {
        now: () => now, version, cells: () => [aged()], scopeOf: () => 'TC',
        lastActiveMs: () => now, isCoordinator: coordinator, policy: () => policy,
        seatThresholds: { SPECIAL: 4.6 }, stimulusCompletions: (seat, area) => learning.count(seat, area),
        swap: (id, input) => swapOwnerIf(version, id, input),
        setWriter: (id, input) => setWriterIf(version, id, input),
      });
      const before = pull();
      assert.equal(before.code, 3);
      assert.ok(before.code === 3 && before.breakdown?.includes('below-threshold 1'));
      const holes = detectSupplyHoles([aged()], { nowMs: now, policy: policy.stimulus, isCoordinator: coordinator });
      assert.equal(holes.length, 1);
      assert.equal(syncSupplyHoleIncidents(io, holes, new Date(now), policy.stimulus).opened.length, 1);
      const incident = readIncidents(io);
      assert.equal(incident.length, 1);
      assert.equal(incident[0]!.key, 'supply-hole:SPECIAL-1');
      assert.equal(incident[0]!.owner, 'OP');
      assert.equal(incident[0]!.meta.deadlineAt, '2026-11-30T14:30:00.000Z');
      assert.equal(syncSupplyHoleIncidents(io, holes, new Date(now), policy.stimulus).opened.length, 0);
      assert.equal(readIncidents(io).length, 1);
      learning.recordCompletion({ seat: 'TC-1', area: 'SPECIAL', cellId: 'SPECIAL-PRE-1' });
      learning.recordCompletion({ seat: 'TC-1', area: 'SPECIAL', cellId: 'SPECIAL-PRE-2' });
      const after = pull();
      assert.equal(after.code, 0);
      assert.ok(after.code === 0 && after.cell.id === 'SPECIAL-1');
      assert.equal(listChecklist(version).items[0]!.owner, 'OP');
      assert.equal(listChecklist(version).items[0]!.writer?.seat, 'TC-1');
      const remaining = detectSupplyHoles(listChecklist(version).items as readonly BoardCell[], { nowMs: now + 60_000, policy: policy.stimulus, isCoordinator: coordinator });
      assert.equal(remaining.length, 0);
      assert.equal(syncSupplyHoleIncidents(io, remaining, new Date(now + 60_000), policy.stimulus).resolved.length, 1);
      assert.equal(readIncidents(io)[0]!.state, 'resolved');
      ctx.recorder.event('supply-hole-resolved', { initial: 'below-threshold', owner: 'OP', deadline: '2026-11-30T14:30:00.000Z', claimedBy: 'TC-1' });
      return { ok: true };
    } finally {
      resetElanousConfigDir();
    }
  },
}];
