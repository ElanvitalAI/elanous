// GUARDIAN-SUPER-ELAN-OBSERVE-COGNIZE-HEAL — synthetic proof scene driving the real worldRows + missing-organ cell + adverse clamp rollback entry points (#44547 · #44537).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChecklistAddInput } from '../../../release-loop/checklist.js';
import type { MissingOrganRow } from '../../../kit/elan-resident/contract.js';
import { missingOrganCellPolicyPath, parseMissingOrganCellPolicy, registerNextMissingOrgan, type MissingOrganBoard } from '../../../kit/elan-organ/dev-task.js';
import { parseWorldRowsPolicy, worldRows } from '../../../kit/res-organs/world-rows.js';
import { calm } from '../../../kit/res-organs/world-scenes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'super-elan-observe-cognize-heal',
  title: 'Guardian super-Elan: sustained desk ask + stopped on-demand host -> spot-launch, 2x missing-organ -> cell, adverse clamp -> auto-rollback',
  async run(ctx) {
    const policyText = readFileSync(join(process.cwd(), 'graphs/policies/guardian-world-rows.yaml'), 'utf8');
    const { policy, errors } = parseWorldRowsPolicy(policyText, { hq: '/tmp/hq' });
    if (!policy || errors.length) {
      return { ok: false, reason: 'guardian-world-rows.yaml failed to parse', diff: errors.join(' | ') };
    }

    const base = calm();
    const now = base.nowMs;
    const ago = (min: number): string => new Date(now - min * 60_000).toISOString();

    // Control (E1): calm world stays quiet.
    const baseline = worldRows(base, policy);

    // 1. Sustained gate-desk scaling request + stopped on-demand host -> demand > 0, host down, spot-launch choice.
    const deskAndHostInput = {
      ...base,
      desk: {
        at: ago(1),
        lanes: [{ lane: 'test-run', queued: 224 + ctx.seed, room: 0, running: 0 }],
        asks: [{ id: `ask-${ctx.seed}`, lane: 'test-run', at: ago(45), slots: 4, decision: 'refused' as const, granted: 0, why: 'no idle host' }],
      },
      hosts: [
        ...(Array.isArray(base.hosts) ? base.hosts : []),
        { host: 'vm-od-1', spot: false, hq: false, state: 'active', health: 'ready', lastSeenAt: ago(1), probed: true, leaseState: 'stopped', load1: 0, ncpu: 4, onboard: null },
      ],
    };
    const observed = worldRows(deskAndHostInput, policy);
    const hasSpotLaunch = observed.choices.some(c => c.action === 'spot-launch' && c.target === 'desk:test-run');
    const hasDeadHost = observed.rows.some(r => r.kind === 'world-host' && r.id === 'vm-od-1' && r.status === 'dead-in-lane');

    // 2. Repeated brain missing-organ (2x) -> creates one deduplicated guardian board cell; 1x stays idle.
    const cellPolicy = parseMissingOrganCellPolicy(readFileSync(missingOrganCellPolicyPath(), 'utf8'));
    const mkBoard = (): MissingOrganBoard & { cells: ChecklistAddInput[] } => {
      const cells: ChecklistAddInput[] = [];
      return { cells, has: id => cells.some(c => c.id === id), add: c => { cells.push(c); }, openWithPrefix: p => cells.filter(c => c.id.startsWith(p)).length };
    };
    const organRow = (atMin: number): MissingOrganRow => ({
      at: ago(atMin), agent: 'guardian', organ: 'credential-renew', kpi: 'subs_kpi_breached', why: 'codex-home expired', source: 'brain',
    });
    const onceBoard = mkBoard();
    const onceRes = registerNextMissingOrgan([organRow(5)], onceBoard, cellPolicy, now);
    const repeatBoard = mkBoard();
    const repeatRes = registerNextMissingOrgan([organRow(10), organRow(2)], repeatBoard, cellPolicy, now);
    const dupRes = registerNextMissingOrgan([organRow(10), organRow(2)], repeatBoard, cellPolicy, now);

    // 3. Adverse input-cut clamp on a non-overloaded lane -> harmfulClamps triggers auto-rollback; hot lane stays intact.
    const adverseClampInput = {
      ...base,
      clamps: [{
        stage: 'test', cap: 1, from: 12, at: ago(15), until: new Date(now + 20 * 60_000).toISOString(),
        why: 'adverse cut', inputAgeMin: 5, queueAt: 20, queueNow: 80, laneOverloaded: false,
      }],
    };
    const hotClampInput = {
      ...base,
      clamps: [{
        stage: 'test', cap: 1, from: 12, at: ago(15), until: new Date(now + 20 * 60_000).toISOString(),
        why: 'hot lane cut', inputAgeMin: 5, queueAt: 20, queueNow: 80, laneOverloaded: true,
      }],
    };
    const adverse = worldRows(adverseClampInput, policy);
    const hot = worldRows(hotClampInput, policy);

    const summary = {
      baselineDemand: baseline.demand,
      observedDemand: observed.demand,
      hasSpotLaunch,
      hasDeadHost,
      onceStatus: onceRes.status,
      repeatStatus: repeatRes.status,
      dupStatus: dupRes.status,
      cellsCreated: repeatBoard.cells.map(c => c.id),
      harmfulClamps: adverse.harmfulClamps,
      hotHarmfulClamps: hot.harmfulClamps,
    };
    ctx.recorder.event('guardian.super-elan-observe-cognize-heal', summary);

    const ok = observed.demand > baseline.demand
      && !baseline.choices.some(c => c.action === 'spot-launch' || c.action === 'host-quarantine')
      && hasSpotLaunch
      && hasDeadHost
      && onceRes.status === 'idle' && onceBoard.cells.length === 0
      && repeatRes.status === 'registered' && repeatBoard.cells.length === 1
      && repeatBoard.cells[0]?.id.startsWith('ELAN-GAP-GUARDIAN-') === true
      && dupRes.status === 'idle' && repeatBoard.cells.length === 1
      && adverse.harmfulClamps.includes('test')
      && hot.harmfulClamps.length === 0;

    return ok
      ? { ok: true }
      : { ok: false, reason: 'guardian super-elan invariants did not all pass', diff: JSON.stringify(summary) };
  },
}];
