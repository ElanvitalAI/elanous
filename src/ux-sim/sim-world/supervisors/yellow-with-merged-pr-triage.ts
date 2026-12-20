import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { parseGoalContract } from '../../../kit/goal-contract/index.js';
import { freshButlerQueue, laneOf, loadJudgeQueuePolicy, queueReasonFor } from '../../../kit/judge-queue/index.js';
import { readRefusalCache, REFUSAL_CACHE_FILE } from '../../../kit/judge-refusal-cache/index.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { triageGreen } from '../../../release-loop/green-triage.js';
import { cellWaitOf, lanesOfTriage } from '../../../steward/space/cell-wait.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const scene = 'GOAL-YELLOW-WITH-MERGED-PR-TRIAGE-PROOF';
const start = Date.parse('2026-12-19T10:00:00Z');
const focused = 'src/ux-sim/sim-world/supervisors/yellow-with-merged-pr-triage.sim.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scene,
  title: 'Fresh and cached review refusals wait for the judge while missing scenes stay hand work',
  async run(ctx) {
    const parsed = parseGoalContract(parse(readFileSync(join(repo, 'docs/goals/YELLOW-WITH-MERGED-PR-TRIAGE.contract.yaml'), 'utf8')));
    if ('error' in parsed) throw new Error(parsed.error);
    const contract = parsed.value;
    const policies = lintAgentDir(join(repo, 'graphs/loop-agents/judge-butler'), { triggersDir: join(repo, 'graphs/triggers') }).compiled!.policies;
    const cells = new Map<string, CellIn>();
    const facts = new Map<number, PrFacts>();
    const merged = new Map<number, string>();
    const greenLanes: string[] = [];
    const summaries: SimSummaryIn[] = [];
    const ids = ['REVIEW-WAIT-CELL', 'ABSENT-SCENE', 'UNREGISTERED', 'EVIDENCE-CELL', 'MISSING-CELL'];
    for (const [i, id] of ids.entries()) {
      const pr = 47908 + i;
      const head = pr.toString(16).padEnd(40, 'a');
      const lane = `${pr}-${head.slice(0, 12)}-sim`;
      merged.set(pr, head);
      greenLanes.push(lane);
      cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM', evidence: `#${pr} merged`, doneCriterion: 'The scene passes on the landed head',
        contract: id === 'UNREGISTERED' ? { ...contract, edges: contract.edges.map(row => ({
          ...row, proof: { ...row.proof, ref: 'supervisors/SCENE-NOT-REGISTERED' },
        })) } : contract });
      facts.set(pr, { pr, merged: true, landedHead: head, files: ['src/judge-butler/body.ts', focused], securityFindings: [],
        binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        reviewCoreClear: false, securityClear: true, ...(id === 'ABSENT-SCENE' ? { reviewSceneAbsent: ['SCENE-NOT-REGISTERED'] } : {}),
        receipt: id === 'MISSING-CELL' ? null : { head, dir: `PREGATE-GREEN/${lane}`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: [focused] } });
      if (id === 'EVIDENCE-CELL') continue;
      for (const seed of [1, 2, 3, 4, 5]) {
        summaries.push({ runId: `${pr}-${head.slice(0, 12)}-s${seed}-${scene}`, summary: {
          scenarios: (['legacy', 'graph'] as const).map(engine => ({ world: 'supervisors', scenario: scene, engine, seed,
            expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })),
        } });
      }
    }
    const ports: ButlerPorts = {
      memory: fileMemory(ctx.universeRoot), merged: new Set(merged.keys()),
      readCell: id => cells.get(id) ?? null,
      freshFacts: c => new Map([...facts].filter(([pr]) => c.evidence?.includes(`#${pr}`))),
      sign() { throw new Error('Unexpected signature'); },
      decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
      judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({
        id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'Receipt present',
      })) }),
      simSummaries: () => summaries, prSimSummaries: () => [],
      simSourceAt: (_head, path) => readFileSync(join(repo, path), 'utf8'),
      expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
    };
    const items = [...cells.values()] as ChecklistItem[];
    const policy = loadJudgeQueuePolicy();
    for (const minute of [0, 1, 2, 3]) {
      if (minute === 2) {
        // Replay the pre-triage writer's key and row shape on the same inputs, still within the carry window.
        const { cell, parts, why, at } = readRefusalCache(ports.memory.root).get('REVIEW-WAIT-CELL')!;
        const key = createHash('sha256').update(JSON.stringify([cell, parts.head, parts.receipt, parts.scene, parts.contract])).digest('hex').slice(0, 16);
        const legacy = { schema: 'judge-refusal-cache/1', cell, key, parts, why, at };
        appendFileSync(join(ports.memory.root, REFUSAL_CACHE_FILE), JSON.stringify(legacy) + '\n');
      }
      const now = new Date(start + minute * 60_000);
      const report = await withPolicies(policies, () => runTick({ now, version: '0.4.20', build: 'b'.repeat(40),
        cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [] }, ports));
      const raw = { at: now.toISOString(), queue: report.queue };
      const snapshot = freshButlerQueue(raw, now, policy).snapshot;
      const stale = freshButlerQueue(raw, new Date(+now + (policy.triageFreshMin + 1) * 60_000), policy).snapshot;
      const triage = (butlerQueue: typeof snapshot) => triageGreen('0.4.20', items, { merged, greenLanes, butlerQueue }).rows;
      const rows = triage(snapshot);
      const lanes = lanesOfTriage(rows);
      const staleLanes = lanesOfTriage(triage(stale));
      const review = report.signRefused.find(r => r.cell === 'REVIEW-WAIT-CELL');
      const seen = {
        carried: review?.carriedMin ?? null, wait: review?.wait, stale: stale !== null,
        signable: laneOf(queueReasonFor('sign', { vetoed: false, held: false, refused: false })),
        cells: ids.map(id => {
          const row = report.queue?.find(r => r.cell === id);
          const bucket = rows.judge.find(r => r.id === id)?.judge ?? (rows.evidence.some(r => r.id === id) ? 'evidence' : 'supply');
          const input = { prs: [], receipts: [], verdicts: [] };
          return [id, row?.reason, row?.lane, bucket, cellWaitOf(id, { ...input, lanes }), cellWaitOf(id, { ...input, lanes: staleLanes })];
        }),
      };
      ctx.recorder.event('yellow-merged-triage', seen);
      const want = {
        carried: minute === 1 || minute === 3 ? 1 : null, wait: 'review', stale: false, signable: 'butler',
        cells: [
          ['REVIEW-WAIT-CELL', 'review-wait', 'jud', 'JUD', 'awaiting-judge', 'awaiting-judge'],
          ...['ABSENT-SCENE', 'UNREGISTERED', 'EVIDENCE-CELL'].map(id => [id, 'sign-refused', 'evidence', 'evidence', null, 'awaiting-judge']),
          ['MISSING-CELL', 'missing', 'evidence', 'evidence', null, 'awaiting-judge'],
        ],
      };
      if (JSON.stringify(seen) !== JSON.stringify(want)) return { ok: false, reason: `Tick ${minute + 1}`, diff: JSON.stringify({ seen, want, refused: report.signRefused }) };
    }
    return { ok: true };
  },
}];
