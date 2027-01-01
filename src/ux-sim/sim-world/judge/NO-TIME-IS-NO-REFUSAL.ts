// 12-29 02:38 and 03:02: 12 of 33 refusals said «goal floor input unavailable: head … unreadable» or «tick budget exhausted», and each sent a letter to the owner.
// The commits were in headquarters' store: the signing time was over, so git got no time. That says nothing about the work.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { sceneCheckLines } from '../../../kit/requirement-judge/scene-check-line.js';
import { sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { TickBudgetExpired } from '../../../kit/tick-clock/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const scene = 'SETTLED-FORMULA-ONE', file = 'src/kit/requirement-judge/sign-decision.ts', source = (_head: string, path: string) => readFileSync(join(process.cwd(), path), 'utf8');
const proof = { kind: 'sim', ref: `supervisors/${scene}`, status: 'exists' } as const, T0 = Date.parse('2026-12-29T00:00:00Z');
const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: 'The change is read before it is judged', security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'The change cannot be read', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'A round of the judge', proof }] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'NO-TIME-IS-NO-REFUSAL', title: 'A change nobody had time to read is not a refusal of the work',
  async run(ctx) {
    const wrong: string[] = [];
    const round = async (name: string, read: (over: () => void) => ReturnType<NonNullable<ButlerPorts['goalFloorInput']>>) => {
      let clock = T0; const letters: string[] = [], id = `CELL-${name}`, head = 'a'.repeat(40), memory = fileMemory(join(ctx.universeRoot, name));
      const cell: CellIn = { id, title: id, status: 'yellow', contract, evidence: '#101 merged', doneCriterion: 'The scene passes', updatedAt: '2026-12-28T00:00:00Z', updatedBy: 'SIM' };
      const facts = new Map<number, PrFacts>([[101, { pr: 101, merged: true, landedHead: head, files: [file], securityFindings: [], reviewCoreClear: true, securityClear: true,
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        receipt: { head, dir: 'receipt', focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [file], grade: 'L2' } }]]);
      const passed = [1, 2, 3, 4, 5].map(seed => ({ runId: `101-${head.slice(0, 12)}-s${seed}-${scene}`, summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({ world: 'supervisors',
        scenario: scene, engine, seed, expected: 'green' as const, actual: 'pass' as const, verdict: 'pass' as const, diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } }));
      const ports: ButlerPorts = { memory, merged: new Set([101]), clockMs: () => clock, freshFacts: () => facts, readCell: () => cell, simSummaries: () => passed, simSourceAt: source,
        judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: [{ id: input.requirements[0]!.id, classification: 'must', fulfilled: true, evidenceIds: ['SCENE'],
          reason: [...sceneCheckLines(input.evidence[0]!.text, sceneModule('supervisors', scene)!, head, 101, source)][0] ?? '' }] }),
        sign: () => { wrong.push(`${name}: signed`); }, expireHolds: () => [], post: (_key, _to, body) => { letters.push(body); return 1; }, answerHand: () => null, escalateHand: () => null, doorHoldMs: 0,
        goalFloorInput: () => read(() => { clock += 120_000; }) };
      const report = await runTick({ now: new Date(T0), version: '0.4.31', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [], signDeadlineMs: T0 + 60_000, workDeadlineMs: T0 + 600_000 }, ports);
      const said = { refused: report.signRefused.map(x => x.why), notJudged: report.notSigned.map(x => x.why), letters: letters.filter(x => x.includes(id)).length, next: memory.readState().signCarry ?? [] };
      ctx.recorder.event(name, said);
      return { ...said, id };
    };
    const unreadable = (): never => { throw new Error('head 6ad4e7c41506 unreadable'); };
    const late = [await round('git-had-no-time', over => { over(); return unreadable(); }), await round('time-was-over', over => { over(); throw new TickBudgetExpired(); })];
    for (const r of late) {
      if (r.refused.length || r.letters) wrong.push(`${r.id}: ${r.refused.length} refusals and ${r.letters} letters for a change nobody had time to read`);
      if (r.next.join() !== r.id) wrong.push(`${r.id}: the next round does not ask it first (${r.next.join(' ') || 'nothing kept'})`);
    }
    const lost = await round('change-is-lost', unreadable);
    if (lost.refused.length || lost.letters) wrong.push(`an unreadable change was counted as ${lost.refused.length} refusals`);
    if (!lost.notJudged.some(why => why.includes('6ad4e7c41506 unreadable'))) wrong.push(`the report does not name the unreadable change: ${lost.notJudged.join(' ') || 'nothing'}`);
    // Control: a change that was read and lacks what its goal names is refused, as before.
    const lacking = await round('file-is-missing', () => ({ goal: '하한 파일: src/missing.ts', diff: { files: [file], addedFiles: [], diffText: '+change' } }));
    if (!lacking.refused.some(why => why.startsWith('goal-floor-miss: file:src/missing.ts'))) wrong.push(`a missing file was not refused: ${lacking.refused.join(' ') || lacking.notJudged.join(' ') || 'nothing said'}`);
    return wrong.length ? simWorldFailure(wrong.join('\u2028')) : { ok: true };
  },
}];
