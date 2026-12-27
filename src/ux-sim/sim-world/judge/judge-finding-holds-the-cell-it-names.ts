import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { contractReviewAtLanded, scopeFactsForCell, type ReviewCellScope } from '../../../kit/requirement-judge/contract-review.js';
import { sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { sceneCheckLines } from '../../../kit/requirement-judge/scene-check-line.js';
import type { SimWorldScenario } from '../types.js';

const ID = 'JUDGE-FINDING-HOLDS-THE-CELL-IT-NAMES';
const pr = 9100001, head = 'a'.repeat(40), file = 'src/kit/requirement-judge/contract-evidence.ts';
const ids = ['CELL-ONE', 'CELL-TWO', 'CELL-THREE', 'CELL-FOUR', 'CELL-FIVE', 'CELL-SIX', 'CELL-SEVEN', 'CELL-EIGHT'];
const text = '증명 부족: the proof writes its own answer';
const proof = { kind: 'sim' as const, ref: 'supervisors/SETTLED-FORMULA-ONE', status: 'exists' as const };

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A review finding holds its named cell', async run(ctx) {
  const root = ctx.universeRoot, errors: string[] = [];
  mkdirSync(join(root, 'review-results'), { recursive: true });
  const check = (name: string, expected: unknown, actual: unknown) => {
    if (JSON.stringify(expected) !== JSON.stringify(actual)) errors.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
  };
  const run = async (name: string, finding: Record<string, unknown>, ownerEvidence = `#${pr}`) => {
    writeFileSync(join(root, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({ pr, headCommit: head, reviewed: true, verdict: 'warn', mustFix: [], securityFindings: [], findings: [finding] }));
    const cells = new Map<string, CellIn>(ids.map((id, i) => [id, { id, title: id, status: 'yellow', evidence: i ? `#${pr}` : ownerEvidence,
      contract: { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
        core: [{ id: 'C1', claim: ['A receipt remains bound to its head', 'A report identifies its evidence', 'A command returns its answer', 'A record keeps its author', 'A worker recovers its lease', 'A clock measures expiry', 'A queue preserves ordering', 'A policy refuses unknown'][i]!, security4: 'none', proof }],
        edges: [{ id: 'E1', case: ['A receipt is stale', 'A report is missing', 'A command times out', 'A record has no author', 'A lease is contested', 'A clock goes backwards', 'A queue is empty', 'A policy cannot load'][i]!, expect: 'fixed', proof }],
        universe: [{ id: 'U1', universe: 'test', event: ['A landed receipt is read', 'A report is submitted', 'A command is executed', 'A record is written', 'A lease is renewed', 'A deadline is reached', 'A queue is drained', 'A policy is checked'][i]!, proof }] } }]));
    const base: PrFacts = { pr, merged: true, landedHead: head, files: [file], securityFindings: [],
      binding: { declared: ids, title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: false, securityClear: true,
      receipt: { head, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [file], grade: 'L2' } };
    const facts = new Map([[pr, base]]);
    const review = (n: number, h: string, _supplies: unknown, cellScope?: ReviewCellScope) =>
      contractReviewAtLanded(root, n, h, { cellScope, ruling: () => null });
    const summaries = [1, 2, 3, 4, 5].map(seed => ({ runId: `${pr}-${head.slice(0, 12)}-s${seed}-SETTLED-FORMULA-ONE`, summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({ world: 'supervisors', scenario: 'SETTLED-FORMULA-ONE', engine, seed, expected: 'green' as const, actual: 'pass' as const, verdict: 'pass' as const, diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } }));
    const ports: ButlerPorts = { memory: fileMemory(join(root, name)), merged: new Set([pr]),
      freshFacts: cell => scopeFactsForCell(new Map(facts), cell.id, [...cells.values()] as ChecklistItem[], review),
      readCell: id => cells.get(id) ?? null,
      sign: (id, evidence, _expected, attribution, commit) => commit(() => { cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: attribution.decidedBy }); }),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
      judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: [{ id: input.requirements[0]!.id, classification: 'must', fulfilled: true, evidenceIds: ['SCENE'], reason: [...sceneCheckLines(input.evidence[0]!.text, sceneModule('supervisors', 'SETTLED-FORMULA-ONE')!, head, pr, (_h, path) => readFileSync(join(process.cwd(), path), 'utf8'))][0] ?? '' }] }), simSummaries: () => summaries,
      simSourceAt: (_head, path) => { try { return readFileSync(join(process.cwd(), path), 'utf8'); } catch { return null; } }, doorHoldMs: 0 };
    const result = await runTick({ now: new Date('2026-12-25T00:00:00Z'), version: '9.9.9', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
    return { result, cells };
  };
  const good = await run('good', { text, class: 'edge', scene: 'CELL-ONE' });
  check('C1 named cell stays waiting', false, good.result.signed.includes('CELL-ONE'));
  check('C1 named cell waits for review', true, good.result.signRefused.some(r => r.cell === 'CELL-ONE' && r.wait === 'review'));
  check(`U1 seven other cells sign; refusals ${JSON.stringify(good.result.signRefused)} notSigned ${JSON.stringify(good.result.notSigned)}`, ['CELL-TWO', 'CELL-THREE', 'CELL-FOUR', 'CELL-FIVE', 'CELL-SIX', 'CELL-SEVEN', 'CELL-EIGHT'], good.result.signed.slice().sort((a, b) => ids.indexOf(a) - ids.indexOf(b)));
  for (const id of ids.slice(1)) check(`C1 ${id} identifies finding left to CELL-ONE`, true, good.cells.get(id)?.evidence?.includes(`${text} — left to CELL-ONE`));
  for (const [name, finding, evidence] of [
    ['no-scene', { text, class: 'edge' }, undefined],
    ['uncarried', { text, class: 'edge', scene: 'CELL-ONE' }, '#999'],
    ['asked-in-text', { text: `${text} CELL-TWO`, class: 'edge', scene: 'CELL-ONE' }, undefined],
    ['security', { text, class: 'edge', scene: 'CELL-ONE', category: 'auth' }, undefined],
  ] as const) {
    const outcome = await run(name, finding, evidence);
    check(`E1 ${name} holds CELL-TWO`, false, outcome.result.signed.includes('CELL-TWO'));
    if (name !== 'asked-in-text') check(`E1 ${name} holds all eight`, [], outcome.result.signed);
  }
  ctx.recorder.event('judge:finding-cell', { errors });
  return errors.length ? { ok: false, diff: errors.join('\u2028') } : { ok: true };
} }];