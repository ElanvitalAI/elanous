import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stageSlotsTable } from '../../../cli/stage-slots-cli.js';
import { measureStageSlots, parseSignalFile, stageRunsPath } from '../../../kit/stage-slots/live.js';
import { publishStageSlots } from '../../../kit/stage-slots/node.js';
import { STAGES } from '../../../kit/stage-slots/index.js';
import type { SimWorldScenario } from '../types.js';
import { caps } from './stage-elastic.js';

const cases = [
  ['judge', 'REVIEW-LOOP', 'judge-evidence'], ['repair', 'RUN-DOCTOR', 'land-repair'],
  ['cheap-check', 'GATE-DESK', 'cheap-check'], ['cleanup', 'RUN-DOCTOR', 'cleanup'],
  ['gate', 'GATE-DESK', 'pregate-light'], ['rail', 'RELEASE-ROCKET', 'rail'],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-STAGE-SLOTS-PHASE2-STAGES-PROOF', title: 'Each live queue resizes only its own stage in one tick',
  async run(ctx) {
    const now = Date.UTC(2026, 11, 21);
    const ages = [3, 11, 29]; // Synthetic queue with a distinct middle age.
    for (const [stage, owner, kind] of cases) {
      const stateRoot = mkdtempSync(join(ctx.universeRoot, stage + '-'));
      const write = (file: string, value: unknown) => {
        const path = join(stateRoot, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
      };
      const measure = (recordQueues: boolean) => measureStageSlots({ stateRoot, now, recordQueues, review: null, landActiveTick: null });
      const before = measure(false).snapshot;
      if (!publishStageSlots(before, 'manual', [], 'seed', stateRoot)) throw Error('Seed failed');
      const rows = ages.map((age, i) => ({ id: String(i), at: new Date(now - age * 60_000).toISOString() }));
      if (stage === 'judge') write('loop-agents/judge-butler/last-tick.json', {
        at: new Date(now).toISOString(), queue: rows.map(r => ({ lane: 'evidence', since: r.at })) });
      else if (stage === 'rail') write('stage-ledger/rail.jsonl', rows.map(r => JSON.stringify({
        ...r, stage, phase: 'request', path: kind, actor: owner, meta: { kind } })).join('\n') + '\n');
      else if (stage === 'gate' || stage === 'cheap-check') {
        for (const r of rows) write(`gate-desk/jobs/job-${r.id}.json`, { key: 'job-' + r.id, kind, status: 'queued', queuedAt: r.at });
      } else write('loop-agents/fleet-conductor/ledger.json', {
        goals: Object.fromEntries(rows.map(r => [r.id, { ...r, status: 'verified', kind }])) });
      const { snapshot, policy } = measure(true);
      if (!publishStageSlots(snapshot, 'live', [], stage, stateRoot)) throw Error('Publish failed');
      const old = caps(before), next = caps(snapshot), demand = policy.stages[stage]?.demand;
      const table = stageSlotsTable({ stateRoot }, now);
      const lines = table.split('\n').filter(line => line.startsWith(stage + ' '));
      const changes = parseSignalFile(stageRunsPath(stateRoot));
      ctx.recorder.event('stage-phase2', { stage, old, next, table, changes });
      if (demand?.scalerOwner !== owner || demand.jobKind !== kind || snapshot.stages[stage].waitP50Min !== 11
        || lines.length !== 1 || lines[0]!.trim().split(/\s+/u).slice(1, 4).join(' ') !== '3 11 1→3'
        || changes.length !== 1 || next[stage] <= old[stage] || !STAGES.every(s => s === stage || next[s] === old[s]))
        return { ok: false, reason: stage, diff: JSON.stringify({ old, next, table, changes }) };
    }
    return { ok: true };
  },
}];
