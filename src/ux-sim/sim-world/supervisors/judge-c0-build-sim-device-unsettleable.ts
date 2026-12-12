import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { parseGoalContract } from '../../../kit/goal-contract/index.js';
import { contractUnregisteredScenes } from '../../../kit/requirement-judge/contract-evidence.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-C0-BUILD-SIM-DEVICE-UNSETTLEABLE',
  title: 'A registered device clears C0 in the judge lane',
  async run(ctx) {
    const id = ctx.scenarioId;
    const test = { kind: 'test', ref: 'change.test.ts', status: 'exists' } as const;
    const command = `bun test ${test.ref}`;
    const result = parseGoalContract({
      contract: 'goal-contract@1', sim: { device: 'ops', status: 'new' },
      core: [{ id: 'C1', claim: 'Exercise the PR change', security4: 'none', proof: test }],
      edges: [{ id: 'E1', case: 'Exercise the edge', expect: 'pinned', proof: test }],
      universe: [{ id: 'U1', universe: 'test', event: 'Run the test in isolation',
        proof: { kind: 'synthetic', ref: command, status: 'exists' } }],
    });
    if ('error' in result) return { ok: false, diff: result.error };

    for (const world of ['desktop', 'op', 'ops', 'supervisors']) {
      const proof = { kind: 'sim', ref: `${world}/BUILD-SIM-DEVICE`, status: 'exists' } as const;
      const ordinary = { ...result.value, core: [{ ...result.value.core[0]!, id: 'C1', proof }] };
      const unregistered = contractUnregisteredScenes(ordinary);
      if (unregistered.length) return { ok: false, diff: `World registration lost: ${unregistered.join(', ')}` };
    }

    const pr = ctx.seed;
    const head = 'a'.repeat(40);
    const now = new Date();
    const facts = new Map<number, PrFacts>([[pr, {
      pr, merged: true, landedHead: head, files: [test.ref], securityFindings: [],
      reviewCoreClear: true, securityClear: true,
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
      receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`, focusedFiles: 1,
        focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [test.ref], grade: 'L2' },
    }]]);
    let cell: CellIn = { id, title: id, status: 'yellow', owner: 'SIM-H', contract: result.value,
      evidence: `pull/${pr} merged\nE4 test 층 — runId ${id} · 칸 ${id} · 명령: ${command} · rc 0` };
    const ports: ButlerPorts = {
      memory: fileMemory(join(ctx.universeRoot, 'judge-c0')), merged: new Set([pr]),
      readCell: () => cell, freshFacts: () => facts, simSummaries: () => [],
      sign: (_id, evidence) => { cell = { ...cell, status: 'green', evidence }; },
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    };
    const tick = await runTick({ now, version: null, cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
    if (cell.status !== 'green' || tick.signRefused.length) return { ok: false, diff: JSON.stringify(tick) };
    ctx.recorder.event('contract-c0-signed', { cell: id, device: result.value.sim?.device, pr });
    return { ok: true };
  },
}];
