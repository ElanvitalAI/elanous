import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';
import { fileDeskStore, handleGoalFloorMissRefusal } from '../../../kit/gate-desk/index.js';

const id = 'FLEET-PR-GOAL-FLOOR';
const goal = '# WIN-ONBOARD-DOCTOR-NATIVE-WSL\n신설: src/cli/doctor-onboarding.ts\n필수 옵션: --onboarding';

async function runTickCase(ctx: SimWorldScenarioContext, name: string, title: string, merged: boolean) {
  const head = 'a'.repeat(40);
  let cell: CellIn = { id, title, status: 'yellow', owner: 'OP', evidence: merged ? '#44986 merged' : '#44986', doneCriterion: 'doctor --onboarding works', updatedAt: '2026-11-30T00:00:00.000Z', updatedBy: 'HAND-14' };
  const facts = new Map<number, PrFacts>([[44986, { pr: 44986, merged, landedHead: head, files: ['src/cli/doctor-readiness.ts'], securityFindings: [], binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, receipt: { head, dir: `PREGATE-GREEN/44986-${head.slice(0, 12)}-host-a`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, grade: 'L2', focusedExit: 0 } }]]);
  const dispatched: Array<{ cellId: string; pr: number; goalWithFloor: string }> = [];
  const store = fileDeskStore(join(ctx.universeRoot, `${name}-desk`), () => 1700000000000);
  const ports: ButlerPorts = {
    memory: fileMemory(join(ctx.universeRoot, name)), merged: new Set(merged ? [44986] : []),
    sign: (_id, evidence, _expected, attribution) => { cell = { ...cell, status: 'green', evidence, updatedBy: attribution.decidedBy }; },
    readCell: () => cell, freshFacts: () => facts, expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    goalFloorInput: (cellId, fact) => cellId === id && fact.pr === 44986 ? { goal: title, diff: { files: ['src/cli/doctor-readiness.ts'], addedFiles: [], diffText: '+copy tweak\n' } } : null,
    goalFloorRefusal: input => { handleGoalFloorMissRefusal(store, input, 1700000000000, req => { dispatched.push(req); return { ok: true, runId: 'sim-run' }; }); },
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must', fulfilled: true, evidenceIds: ['PR-44986'], reason: 'ok' })) }),
  };
  const view: ButlerView = { now: new Date('2026-11-30T01:40:00.000Z'), version: '0.4.1', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] };
  const result = await runTick(view, ports);
  if (!merged) await runTick(view, ports);
  return Object.assign(result, { dispatched, cellStatus: cell.status });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-PR-GOAL-FLOOR-REPAIR',
  title: 'Real tick refuses a fleet PR missing its goal floor',
  async run(ctx) {
    const baseline = await runTickCase(ctx, 'baseline', '# COPY-ONLY\nFix typo in help text', true);
    if (!baseline.signed.includes(id)) return { ok: false, diff: `Expected no-floor PR to be signed green; observed ${JSON.stringify(baseline.signRefused)}.` };
    const result = await runTickCase(ctx, 'floor', goal, true);
    const why = result.signRefused.find(r => r.cell === id)?.why ?? (result.signed.includes(id) ? 'signed green' : 'no decision');
    if (!why.includes('goal-floor-miss') || !why.includes('src/cli/doctor-onboarding.ts') || !why.includes('--onboarding')) {
      return { ok: false, diff: `Expected goal-floor-miss naming src/cli/doctor-onboarding.ts and --onboarding; observed ${why}.` };
    }
    const pending = await runTickCase(ctx, 'pending', goal, false);
    const pendingWhy = pending.signRefused.find(r => r.cell === id)?.why ?? 'no decision';
    if (!pendingWhy.includes('goal-floor-miss')) return { ok: false, diff: `Expected unlanded PR #44986 to receive goal-floor-miss and relaunch; observed ${pendingWhy}.` };
    const sent = pending.dispatched;
    if (sent.length !== 1 || sent[0]?.cellId !== id || sent[0]?.pr !== 44986 || !sent[0]?.goalWithFloor.includes('src/cli/doctor-onboarding.ts') || !sent[0]?.goalWithFloor.includes('--onboarding') || pending.cellStatus !== 'yellow') return { ok: false, diff: `Expected one same-cell #44986 dispatch with floor and yellow cell; observed ${JSON.stringify({ sent, status: pending.cellStatus })}.` };
    return { ok: true };
  },
}];
