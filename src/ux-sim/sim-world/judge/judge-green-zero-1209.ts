import { deepStrictEqual, equal, match } from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import type { CellIn } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { parseGoalContract } from '../../../kit/goal-contract/index.js';
import { contractSecurityClear } from '../../../kit/requirement-judge/contract-evidence.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-GREEN-ZERO-1209',
  title: 'Refresh stale PR scenes and settle post-land contract security',
  async run(ctx) {
    const head = 'cd'.repeat(20);
    const path = 'src/judge-butler/collector.test.ts';
    const pack = 'src/ux-sim/worlds/packs/supervisors/child-harness-bg-subagent-wait.yaml';
    const cache = join(ctx.universeRoot, 'pr-meta.json');
    const stale = { head, files: [path, pack], title: 'Collector', headRef: 'fix/collector',
      ownScenes: [], ownScenesScoped: true, ownScenesHead: head, ownScenesIndex: '1:deadbeef',
      diffScenes: [], diffScenesScoped: true, diffScenesHead: head, diffScenesIndex: '1:deadbeef' };
    writeFileSync(cache, JSON.stringify({
      44562: { ...stale, body: 'JB-SIM-SCENES-OWN-DIFF' },
      44585: { ...stale, body: 'CHILD-HARNESS-BG-SUBAGENT-WAIT and JB-SIM-SCENES-OWN-DIFF' },
    }));
    const reads: number[] = [];
    const deps: CollectorDeps = {
      cacheDir: ctx.universeRoot, merged: new Map([[44562, 'a'.repeat(40)], [44585, 'b'.repeat(40)]]),
      landedHead: () => head, prMeta: () => null,
      ownChange: pr => {
        reads.push(pr);
        return `diff --git a/${pack} b/${pack}\n+  - id: CHILD-HARNESS-BG-SUBAGENT-WAIT\n`;
      },
      securityPostLand: () => true, security: () => [],
      contractReview: () => ({ reviewCoreClear: true, securityClear: false }),
      receipt: pr => ({ head, dir: `PREGATE-GREEN/${pr}-cdcdcdcdcdcd-sim`, focusedFiles: 1,
        focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [path], grade: 'L2' }),
    };
    for (const pass of ['refresh', 'reuse']) {
      const facts = collectPrFacts([44562, 44585], deps);
      deepStrictEqual(facts.get(44562)?.diffScenes, ['CHILD-HARNESS-BG-SUBAGENT-WAIT']);
      deepStrictEqual(facts.get(44562)?.scenes ?? [], []);
      deepStrictEqual(facts.get(44585)?.scenes, ['CHILD-HARNESS-BG-SUBAGENT-WAIT']);
      deepStrictEqual(reads, [44562, 44585]);
      const rows = JSON.parse(readFileSync(cache, 'utf8'));
      match(rows[44562].diffScenesIndex, /^\d+:[0-9a-f]+$/);
      equal(rows[44562].diffScenesIndex === '1:deadbeef', false);
      equal(rows[44585].ownScenesIndex, rows[44562].diffScenesIndex);
      ctx.recorder.event(pass, { reads: reads.length, stamp: rows[44562].diffScenesIndex });
    }

    const test = { kind: 'test', ref: path, status: 'exists' };
    for (const mode of ['clean', 'finding', 'missing']) {
      const id = ctx.scenarioId;
      const proof = mode === 'missing' ? { kind: 'sim', ref: 'supervisors/UNREGISTERED-JUDGE-FIXTURE', status: 'new' } : test;
      const contract = parseGoalContract({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
        core: [{ id: 'C1', claim: 'Refresh stale scenes', security4: 'none', proof }],
        edges: [{ id: 'E1', case: 'Keep current scenes', expect: 'pinned',
          proof: { kind: 'sim', ref: 'supervisors/CHILD-HARNESS-BG-SUBAGENT-WAIT', status: 'exists' } }],
        universe: [{ id: 'U1', universe: 'test', event: 'Collect PR facts',
          proof: { kind: 'synthetic', ref: 'bun test src/judge-butler/collector.test.ts', status: 'exists' } }] });
      if ('error' in contract) return { ok: false, diff: contract.error };
      const facts = collectPrFacts([44562], { ...deps, security: () => mode === 'finding' ? ['secret in log'] : [] });
      const fact = facts.get(44562)!;
      equal(contractSecurityClear([fact]), mode !== 'finding');
      facts.set(44562, { ...fact, binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } });
      let cell: CellIn = { id, title: id, status: 'yellow', owner: 'SIM-H', contract: contract.value,
        evidence: `pull/44562 merged\nE4 test 층 — runId ${id} · 칸 ${id} · 명령: bun test src/judge-butler/collector.test.ts · rc 0` };
      const ports: ButlerPorts = { memory: fileMemory(join(ctx.universeRoot, mode)), merged: new Set([44562]),
        readCell: () => cell, freshFacts: () => facts, simSummaries: () => [1, 2, 3, 4, 5].map(seed => ({
          runId: `44562-cdcdcdcdcdcd-s${seed}-CHILD-HARNESS-BG-SUBAGENT-WAIT`,
          summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({
            world: 'supervisors', scenario: 'CHILD-HARNESS-BG-SUBAGENT-WAIT', engine, seed,
            expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: ctx.universeRoot, wallMs: 1,
          })) },
        })),
        simSourceAt: (sha, file, pr) => sha === head && pr === 44562 && file === 'src/ux-sim/sim-world/supervisors/child-harness-bg-subagent-wait.ts'
          ? readFileSync(new URL('../supervisors/child-harness-bg-subagent-wait.ts', import.meta.url), 'utf8') : null,
        sign: (_id, evidence) => { cell = { ...cell, status: 'green', evidence }; },
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
      const tick = await runTick({ now: new Date(), version: null, cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
      ctx.recorder.event(mode, { status: cell.status, refusals: tick.signRefused });
      equal(cell.status, mode === 'clean' ? 'green' : 'yellow', JSON.stringify({ mode, refused: tick.signRefused, unsigned: tick.notSigned }));
      if (mode === 'missing') match(tick.signRefused[0]?.why ?? '', /계약 장면 미등록 supervisors\/UNREGISTERED-JUDGE-FIXTURE/);
    }
    return { ok: true };
  },
}];
