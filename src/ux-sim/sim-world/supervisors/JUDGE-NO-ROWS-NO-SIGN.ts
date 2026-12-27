import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView, type TickReport } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { parseGoalContract, type GoalContract } from '../../../kit/goal-contract/index.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { judgeCellInput, type ChecklistItem } from '../../../release-loop/checklist.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const SCENE = 'JUDGE-NO-ROWS-NO-SIGN';
const T0 = Date.parse('2026-12-22T06:00:00.000Z');
const head = (pr: number): string => (pr.toString(16).padStart(8, '0') + 'c0ffee').repeat(4).slice(0, 40);
const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
const contractWith = (edge: string, event: string): GoalContract => {
  const parsed = parseGoalContract({
    contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
    core: [{ id: 'C1', claim: 'The run finishes', security4: 'none', proof }],
    edges: [{ id: 'E1', case: edge, expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event, proof }],
  });
  if ('error' in parsed) throw new Error(parsed.error);
  return parsed.value;
};
const row = (engine: 'legacy' | 'graph', seed: number) => ({ world: 'supervisors', scenario: SCENE, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 });
const receipts = (pr: number): SimSummaryIn[] => [1, 2, 3, 4, 5].map(seed =>
  ({ runId: `${pr}-${head(pr).slice(0, 12)}-s${seed}-${SCENE}`, summary: { scenarios: [row('legacy', seed), row('graph', seed)] } }) as unknown as SimSummaryIn);

export const simWorldScenarios: SimWorldScenario[] = [{
  id: SCENE, title: 'A cell without completion rows is never signed; the same cell is signed once it has rows and a scene',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'judge');
    mkdirSync(root, { recursive: true });
    const items = new Map<string, ChecklistItem>(); const facts = new Map<number, PrFacts>(); const disk: SimSummaryIn[] = [];
    // Everything but the rows is met in all three: a landed pull request, its green receipt on that head, a clear review, a green scene.
    const add = (id: string, contract?: GoalContract): void => {
      const pr = 51_430 + items.size; const h = head(pr);
      items.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: `the check stops a wrong pull request · 완료 증거 명령: eln sim run supervisors/${SCENE}`, ...(contract ? { contract } : {}),
        updatedAt: new Date(T0).toISOString(), updatedBy: 'SIM-H-01' } as unknown as ChecklistItem);
      facts.set(pr, { pr, merged: true, landedHead: h, files: ['src/judge-butler/body.ts'], securityFindings: [],
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
        receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: ['src/judge-butler/body.ts'] } });
      disk.push(...receipts(pr));
    };
    add('NO-ROWS'); add('EMPTY-ROWS', { ...contractWith('The edge', 'The event'), core: [] }); add('WITH-ROWS', contractWith('The edge of a cell with rows', 'The event of a cell with rows'));

    let clock = T0; const letters: string[] = []; const ran: string[] = [];
    const cell = (id: string): CellIn | null => { const i = items.get(id); return i ? judgeCellInput(i) as CellIn : null; };
    const ports: ButlerPorts = {
      memory: fileMemory(root), merged: new Set(facts.keys()), clockMs: () => clock,
      sign(id, evidence, _expected, by) { items.set(id, { ...items.get(id)!, status: 'green', evidence, updatedBy: by.decidedBy }); },
      readCell: cell,
      runEvidence: id => { ran.push(id); return { rc: 0, out: '' }; },
      freshFacts: c => { const pr = Number(/#(\d+)/u.exec(c.evidence!)![1]); return new Map([[pr, facts.get(pr)!]]); },
      decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
      judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: input.sceneReview ? 'return diff === null ? { ok: true } : { ok: false, diff };' : 'seeded' })) }),
      simSummaries: () => disk, prSimSummaries: () => [],
      simSourceAt: (_h, path) => readFileSync(join(REPO, path), 'utf8'),
      expireHolds: () => [], post: (_key, _to, body) => { if (body.includes('NO-ROWS') || body.includes('EMPTY-ROWS')) letters.push(body); return null; }, answerHand: () => null, escalateHand: () => null,
    };
    const policies = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'judge-butler'), { triggersDir: join(REPO, 'graphs', 'triggers') }).compiled?.policies ?? {};
    const tick = async (): Promise<TickReport> => {
      const view: ButlerView = { now: new Date(clock), version: '0.4.25', cells: [...items.keys()].map(id => cell(id)!), prFacts: facts, holds: [], blocks: [], hands: [] };
      const report = await withPolicies(policies, () => runTick(view, ports));
      clock += 14 * 60_000;
      ctx.recorder.event('judge.no-rows', { signed: report.signed, notSigned: report.notSigned, refused: report.signRefused });
      return report;
    };
    const is = (what: string, got: unknown, want: unknown): string | null =>
      JSON.stringify(got) === JSON.stringify(want) ? null : `${what}: ${JSON.stringify(got)} instead of ${JSON.stringify(want)}`;
    const whyOf = (r: TickReport, id: string): string => [...r.signRefused, ...r.notSigned].find(x => x.cell === id)?.why ?? '';
    const first = await tick(), again = await tick(); const ranBefore = [...new Set(ran)];
    items.set('NO-ROWS', { ...items.get('NO-ROWS')!, contract: contractWith('The new edge of the first cell', 'The new event of the first cell'), updatedAt: new Date(clock - 60_000).toISOString() });
    const after = await tick();
    const diff = is('signed at first', first.signed, ['WITH-ROWS'])
      ?? is('the reason', ['NO-ROWS', 'EMPTY-ROWS'].map(id => whyOf(first, id).startsWith('no completion rows')), [true, true])
      ?? is('signed on the next tick', again.signed, []) ?? is('letters about them', letters, [])
      ?? is('evidence runs before the rows were written', ranBefore, ['WITH-ROWS'])
      ?? is('signed after the rows were written', after.signed, ['NO-ROWS']);
    return diff === null ? { ok: true } : { ok: false, diff };
  },
}];
