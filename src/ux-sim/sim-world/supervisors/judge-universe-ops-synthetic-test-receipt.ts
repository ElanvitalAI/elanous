import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { parseGoalContract } from '../../../kit/goal-contract/index.js';
import { contractEvidence } from '../../../kit/requirement-judge/contract-evidence.js';
import type { SimWorldScenario } from '../types.js';

const { fixture } = parse(readFileSync(new URL('../../worlds/packs/supervisors/judge-universe-ops-synthetic-test-receipt.yaml', import.meta.url), 'utf8')) as {
  fixture: { test_path: string; head_character: string; head_length: number; receipt_head_length: number; focused_count: number };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-UNIVERSE-OPS-SYNTHETIC-TEST-RECEIPT',
  title: 'Judge settles ops-synthetic from isolated test evidence',
  async run(ctx) {
    const id = ctx.scenarioId;
    const test = { kind: 'test', ref: fixture.test_path, status: 'exists' } as const;
    const command = `bun test ${test.ref}`;
    const result = parseGoalContract({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'new' },
      core: [{ id: 'C1', claim: 'Exercise change', security4: 'none', proof: test }],
      edges: [{ id: 'E1', case: 'Exercise edge', expect: 'pinned', proof: test }],
      universe: [{ id: 'U1', universe: 'ops-synthetic', event: 'Run isolated test',
        proof: { kind: 'synthetic', ref: command, status: 'exists' } }] });
    if ('error' in result) return { ok: false, diff: result.error };
    const pr = ctx.seed;
    const head = fixture.head_character.repeat(fixture.head_length);
    const facts = new Map<number, PrFacts>([[pr, { pr, merged: true, landedHead: head, files: [test.ref], securityFindings: [],
      reviewCoreClear: true, securityClear: true,
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
      receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, fixture.receipt_head_length)}-sim`, focusedFiles: fixture.focused_count,
        focused: { pass: fixture.focused_count, fail: 0 }, focusedExit: 0, focusedList: [test.ref], grade: 'L2' } }]]);
    for (const [name, cmd, rc, shouldSign] of [
      ['match', command, 0, true], ['different', `${command} other`, 0, false], ['failure', command, 1, false],
    ] as const) {
      const line = `E4 test 층 — runId ${id} · 칸 ${id} · 명령: ${cmd} · rc ${rc}`;
      const evidence = contractEvidence(result.value, { sim: { need: 'none' }, focusedTests: [], eventReceipts: [line] });
      if (evidence.passedUniverseRows?.has('U1') !== shouldSign) return { ok: false, diff: `${name}: wrong universe settlement` };
      let cell: CellIn = { id, title: id, status: 'yellow', owner: 'SIM-H', contract: result.value, evidence: `pull/${pr} merged\n${line}` };
      const ports: ButlerPorts = { memory: fileMemory(join(ctx.universeRoot, `judge-${name}`)), merged: new Set([pr]),
        readCell: () => cell, freshFacts: () => facts, simSummaries: () => [],
        sign: (_id, text) => { cell = { ...cell, status: 'green', evidence: text }; },
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
      const tick = await runTick({ now: new Date(), version: null, cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
      if ((cell.status === 'green') !== shouldSign) return { ok: false, diff: `${name}: ${JSON.stringify(tick)}` };
    }
    ctx.recorder.event('ops-synthetic-test-receipt', { cell: id, pr });
    return { ok: true };
  },
}];
