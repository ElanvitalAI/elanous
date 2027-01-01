// Partial evidence: an in-flight PR does not block a separate retry.
import { join } from 'node:path';
import { repairQueue } from '../../../kit/elan-organ/run-repair.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { BodyCtx, Subject } from '../../../loop-agent/runtime.js';
import type { RedGate, RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import type { SimWorldScenario } from '../types.js';

const scenario: SimWorldScenario = {
  id: 'HEAL-FIX-AUDITOR-ORGAN-RUN-DOCTOR-INEFFECTIVE-KPI-2612292317',
  title: 'A waiting PR does not starve another retry',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = Date.parse('2026-12-29T22:38:09Z');
    const headA = 'aaaaaaaaaaaa' + '0'.repeat(28);
    const headB = 'bbbbbbbbbbbb' + '0'.repeat(28);
    const reds = new Map<string, RedGate>();
    const subjects: Subject[] = [];
    for (const [pr, head] of [[63038, headA], [63041, headB]] as const) {
      const id = `${pr}-${head.slice(0, 12)}-host-a`;
      reds.set(id, { id, pr, head, host: 'host-a', at: now - 60_000, stage: 'changed-tsc', exit: 124, failure: 'changed-tsc_RED', mode: 'light', focused: ['src/a.test.ts'] });
      subjects.push({ id, kind: 'red', summary: `#${pr}` });
    }
    const store = fileDeskStore(join(root, 'desk'));
    const kinds = loadJobKinds();
    const deps: RunDoctorDeps = {
      desk: () => ({ store, kinds, prs: [{ number: 63038, headRefOid: headA, files: [{ path: 'src/a.ts' }] }, { number: 63041, headRefOid: headB, files: [{ path: 'src/b.ts' }] }] }),
      redGates: () => [...reds.values()], greens: () => new Map(), failedRuns: () => [], hosts: () => ['host-a', 'host-b'],
      inflight: head => head === 'aaaaaaaaaaaa', diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {},
      retries: () => [], retry: () => ({ ok: true, line: 'ok' }), recordRetry: () => {},
    };
    const card = loadCard('run-doctor');
    const state = fileAgentMemory(root, card.id, card.supervisor).readState();
    const bodyCtx: BodyCtx = { now: new Date(now), card, state, recall: null, level: 'L1' };
    const queue = repairQueue(root, deps);
    const plans = queue.select(bodyCtx, subjects, [], reds, () => ({ kind: 'infra', cls: 'changed-tsc@host-a', rx: 'retry' }), new Map(), new Map(), 24 * 3600_000, [], () => false);
    ctx.recorder.event('selected', { targets: plans.map(p => p.target) });
    if (plans[0]?.target !== '63041-bbbbbbbbbbbb-host-a') return { ok: false, reason: 'waiting PR occupied the first retry slot', diff: JSON.stringify(plans.map(p => p.target)) };
    const result = queue.run(plans[0].action, plans[0].target, bodyCtx);
    if (!result.ok) return { ok: false, reason: 'unrelated retry did not run', diff: result.line };
    const pending = JSON.parse(state.marks!['doctor:queue'] as string) as Array<{ target: string }>;
    if (!pending.some(row => row.target === '63038-aaaaaaaaaaaa-host-a')) return { ok: false, reason: 'waiting failure disappeared from queue', diff: JSON.stringify(pending) };
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scenario,
  { ...scenario, id: 'GOAL-LAND-REPAIR-63326-PROOF' },
];
