// YELLOW-WITH-MERGED-PR-TRIAGE — a yellow cell with a merged PR whose only refusal is the landed-head review waits on the judge lane
// (green-triage «judge now» → `eln work next` awaiting-judge), not on a hand. Drives the REAL judge-butler runTick queue producer
// -> freshButlerQueue -> triageGreen -> cellWaitOf against fake butler ports in ctx.universeRoot.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { parseGoalContract } from '../../../kit/goal-contract/index.js';
import { freshButlerQueue, loadJudgeQueuePolicy } from '../../../kit/judge-queue/index.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { triageGreen } from '../../../release-loop/green-triage.js';
import { cellWaitOf, lanesOfTriage } from '../../../steward/space/cell-wait.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const now = new Date('2026-12-18T21:25:00Z');
const prs: readonly [string, number][] = [['DESKTOP-SHARP-LAZY', 47784], ['WIN-AU-INSTALLER-SELF-KILL', 47956], ['HAND-CELL', 47999]];
const ids = prs.map(([id]) => id);
const focused = 'src/ux-sim/sim-world/supervisors/yellow-with-merged-pr-triage.sim.test.ts';
const contractScene = 'GOAL-YELLOW-WITH-MERGED-PR-TRIAGE-PROOF';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'YELLOW-WITH-MERGED-PR-TRIAGE',
    title: 'Yellow cells with a merged PR and review-only refusal route to the judge lane, not hand work',
    async run(ctx) {
      mkdirSync(ctx.universeRoot, { recursive: true });
      const parsed = parseGoalContract(parse(readFileSync(join(REPO, 'docs/goals/YELLOW-WITH-MERGED-PR-TRIAGE.contract.yaml'), 'utf8')));
      if ('error' in parsed) throw new Error(parsed.error);
      const contract = parsed.value;
      const policies = lintAgentDir(join(REPO, 'graphs/loop-agents/judge-butler'), { triggersDir: join(REPO, 'graphs/triggers') }).compiled!.policies;
      const cells = new Map<string, CellIn>();
      const facts = new Map<number, PrFacts>();
      const merged = new Map<number, string>();
      const greenLanes: string[] = [];
      const summaries: SimSummaryIn[] = [];
      const labels = ['alpha', 'beta', 'gamma'] as const;
      for (const [idx, [id, pr]] of prs.entries()) {
        const tag = labels[idx]!;
        const head = pr.toString(16).padEnd(40, 'a');
        const lane = `${pr}-${head.slice(0, 12)}-sim`;
        merged.set(pr, head);
        greenLanes.push(lane);
        const cellContract = {
          ...contract,
          goal: id,
          core: contract.core.map(r => ({ ...r, claim: `${tag} lane ${r.claim}` })),
          edges: contract.edges.map(r => ({ ...r, case: `${tag} lane ${r.case}` })),
          ...(contract.universe ? { universe: contract.universe.map(r => ({ ...r, event: `${tag} lane ${r.event}` })) } : {}),
        };
        cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM', evidence: `#${pr} merged`, doneCriterion: 'the scene passes', contract: cellContract });
        facts.set(pr, {
          pr, merged: true, landedHead: head, files: ['src/judge-butler/body.ts', focused], securityFindings: [],
          binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
          reviewCoreClear: false, securityClear: true,
          ...(id === 'HAND-CELL' ? { reviewSceneAbsent: ['SCENE-NOT-REGISTERED'] } : {}),
          receipt: { head, dir: `PREGATE-GREEN/${lane}`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0, focusedList: [focused] },
        });
        for (const seed of [1, 2, 3, 4, 5]) {
          summaries.push({
            runId: `${pr}-${head.slice(0, 12)}-s${seed}-${contractScene}`,
            summary: {
              scenarios: (['legacy', 'graph'] as const).map(engine => ({
                world: 'supervisors', scenario: contractScene, engine, seed,
                expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1,
              })),
            },
          });
        }
      }
      const ports: ButlerPorts = {
        memory: fileMemory(ctx.universeRoot),
        merged: new Set(merged.keys()),
        readCell: id => cells.get(id) ?? null,
        freshFacts: c => new Map([...facts].filter(([pr]) => c.evidence?.includes(`#${pr}`))),
        sign() { throw new Error('Unexpected signature'); },
        decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
        judgeCriterion: async input => ({
          trusted: true, policyVersion: 'sim',
          requirements: input.requirements.map(q => ({
            id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'Receipt present',
          })),
        }),
        simSummaries: () => summaries,
        prSimSummaries: () => [],
        simSourceAt: (_head, path) => readFileSync(join(REPO, path), 'utf8'),
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
      };
      const report = await withPolicies(policies, () => runTick({
        now, version: '0.4.22', build: 'b'.repeat(40),
        cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [],
      }, ports));
      const policy = loadJudgeQueuePolicy();
      const raw = { at: now.toISOString(), queue: report.queue };
      const observeAt = (at: Date) => {
        const butlerQueue = freshButlerQueue(raw, at, policy).snapshot;
        const items = [...cells.values()] as ChecklistItem[];
        const rows = triageGreen('0.4.22', items, { merged, greenLanes, butlerQueue }).rows;
        const lanes = lanesOfTriage(rows);
        const input = { prs: [], receipts: [], verdicts: [], lanes };
        return Object.fromEntries(ids.map(id => [id, [
          rows.judge.some(r => r.id === id) ? 'judge' : rows.evidence.some(r => r.id === id) ? 'evidence' : 'supply',
          cellWaitOf(id, input),
        ]]));
      };
      const fresh = observeAt(now);
      const stale = observeAt(new Date(+now + (policy.triageFreshMin + 1) * 60_000));
      writeFileSync(join(ctx.universeRoot, 'observed.json'), JSON.stringify({ queue: report.queue, fresh, stale }));
      ctx.recorder.event('yellow-merged-triage', { queue: report.queue, fresh, stale });

      const judged = ['judge', 'awaiting-judge'];
      const handed = ['evidence', null];
      const green = JSON.stringify(fresh) === JSON.stringify({
        'DESKTOP-SHARP-LAZY': judged,
        'WIN-AU-INSTALLER-SELF-KILL': judged,
        'HAND-CELL': handed,
      });
      const queueReasons = Object.fromEntries(ids.map(id => [id, report.queue?.find(r => r.cell === id)?.reason ?? null]));
      const staleOk = JSON.stringify(stale) === JSON.stringify({
        'DESKTOP-SHARP-LAZY': judged,
        'WIN-AU-INSTALLER-SELF-KILL': judged,
        'HAND-CELL': judged,
      });
      if (!green || queueReasons['DESKTOP-SHARP-LAZY'] !== 'review-wait' || queueReasons['WIN-AU-INSTALLER-SELF-KILL'] !== 'review-wait' || queueReasons['HAND-CELL'] !== 'sign-refused') {
        return { ok: false, reason: 'C1: merged-PR review-wait cells are not judge-now/awaiting-judge from real queue producer', diff: JSON.stringify({ queueReasons, fresh }) };
      }
      if (!staleOk) return { ok: false, reason: 'E3: stale-queue fallback differs', diff: JSON.stringify({ stale }) };
      return { ok: true };
    },
  },
];
