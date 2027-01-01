// 12-28 21:28–22:18: on a loaded machine two rounds of the judge in a row collected for 9 and 10 minutes, planned for 10 more and were cut. Neither asked for
// a scene run, and no cell turned green for more than an hour. Real: the runner of the round, the judge's round, its files. Synthetic: the clock, the landings.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { loadPrFactsCachePolicy } from '../../../kit/pr-facts/sign-cache.js';
import { sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { judgeButlerTickWith, type JudgeButlerTickIo } from '../../../loop-agent/v3/kind-runners.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'CUT-ROUND-GOES-ON', SCENE = 'SETTLED-FORMULA-ONE', MIN = 60_000, FULL_SEC = 600;
const THINGS = ['the lamp', 'the kettle', 'the ladder', 'the bridge', 'the garden', 'the engine'], IDS = THINGS.map((_, i) => `A${i + 1}`);
const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const, file = 'src/kit/requirement-judge/contract-evidence.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'After a cut round the next one goes on with what was collected and planned, and scene runs are asked for in time', async run(ctx) {
  const failures: string[] = [], want = (label: string, expected: unknown, actual: unknown) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`); };

  // The runner: how long may the round after this one collect?
  const now = Date.now(), short = loadPrFactsCachePolicy().cutCollectSec;
  const after = async (phase: string, collectedMinAgo?: number): Promise<{ sec?: number; collectedAt?: unknown }> => {
    const root = mkdtempSync(join(ctx.universeRoot, 'cut-')), home = join(root, 'loop-agents', 'judge-butler'); mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'tick-progress.json'), JSON.stringify({ pid: 99999999, startedAt: 1, phase, enteredAt: 1, phases: {},
      ...(collectedMinAgo === undefined ? {} : { observations: { collectedAt: new Date(now - collectedMinAgo * MIN).toISOString() } }) }));
    const seen: { sec?: number; collectedAt?: unknown } = {};
    const io = { nowMs: () => now, processStartMs: () => now, lock: () => ({ held: false, release() {} }), beat: () => {},
      early: () => ({ collect_budget_sec: 120, collect_hard_budget_sec: FULL_SEC, collect_carry_max_min: 180, collect_kept_min: 60, tick_progress_interval_sec: 1 }),
      liveContext: (_: unknown, opts: { collect?: { hardBudgetSec: number }; mark?: (name: string) => void }) => {
        seen.sec = opts.collect?.hardBudgetSec; opts.mark?.('collect.prs');
        const at = (JSON.parse(readFileSync(join(home, 'tick-progress.json'), 'utf8')) as { observations?: { collectedAt?: string } }).observations?.collectedAt;
        seen.collectedAt = at && Math.round((now - Date.parse(at)) / MIN);
        throw new Error('seen');
      } } as unknown as JudgeButlerTickIo;
    try { await judgeButlerTickWith(io)({ stateRoot: root }); } catch (e) { if (!(e instanceof Error) || e.message !== 'seen') throw e; }
    return seen;
  };
  want('a round cut in its plan is followed by a short collecting', { sec: short, collectedAt: 20 }, await after('body', 20));
  want('and so is one cut behind its plan', { sec: short, collectedAt: 50 }, await after('after-sign.reviews.request', 50));
  want('an hour after the last full collecting it is due again', { sec: FULL_SEC, collectedAt: 0 }, await after('body', 61));
  want('a round of an older version says nothing about its collecting', { sec: FULL_SEC, collectedAt: 0 }, await after('body'));

  // The round itself, on a machine where every look at the clock costs `step` ms.
  const text = readFileSync(join(process.cwd(), sceneModule('supervisors', SCENE)!), 'utf8'), start = Math.floor(now / MIN) * MIN;
  const judge = () => {
    const root = mkdtempSync(join(ctx.universeRoot, 'plan-')), asks: string[] = [];
    const contract = (i: number): GoalContract => ({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: `The colour of ${THINGS[i]} is bound to its head`, security4: 'none', proof }],
      edges: [{ id: 'E1', case: `Another head paints ${THINGS[i]}`, expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: `Load the ledger about ${THINGS[i]}`, proof }] });
    const cells = IDS.map((id, i): CellIn => ({ id, title: id, status: 'yellow', contract: contract(i),
      evidence: `#${301 + i}\nE4 test 층 — runId ${id} · 칸 ${id} · 명령: bun test src/kit/requirement-judge/contract-review.test.ts · rc 0` }));
    const facts = new Map<number, PrFacts>(IDS.map((id, i) => { const head = String(i + 1).repeat(40); return [301 + i, { pr: 301 + i, merged: true, landedHead: head, files: [file], securityFindings: [],
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
      receipt: { head, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [file], grade: 'L2' } } as PrFacts]; }));
    const round = (step: number, cutAfterMs = Infinity, planSec = 5) => {
      let t = start;
      const ports = { memory: fileMemory(join(root, 'state')), merged: new Set(facts.keys()), readCell: (id: string) => cells.find(c => c.id === id)!, freshFacts: () => facts, sign: () => {},
        clockMs: () => { t += step; if (t - start > cutAfterMs) throw new Error('cut'); return t; },
        desk: { submit: (kind: string, params: Record<string, string>) => { if (kind === 'sim-scene') asks.push(params.cell!); return { key: `${kind}-${params.cell}`, reused: false, status: 'queued' }; }, collect: () => [] },
        expireHolds: () => [], post: () => 1, answerHand: () => null, escalateHand: () => null, simSourceAt: () => text, simSummaries: () => [] } as unknown as ButlerPorts;
      return withPolicies({ refusal_cache_max_age_min: 180, plan_assess_sec: planSec, scene_ask_first_sec: 600 }, () => runTick({ now: new Date(start), version: '9.9.9', cells, prFacts: facts, holds: [], blocks: [], hands: [] }, ports));
    };
    const kept = (): number => { const path = join(fileMemory(join(root, 'state')).root, 'readiness.json'); return existsSync(path) ? Object.keys(JSON.parse(readFileSync(path, 'utf8')) as object).length : 0; };
    return { round, kept, asks };
  };
  const slow = judge(), first = await slow.round(2_000) as { planLeft?: number };
  want('a slow plan stops in time and says how many cells are left', true, (first.planLeft ?? 0) > 0 && first.planLeft! < IDS.length);
  want('the scene runs are asked for in the same round', IDS, [...new Set(slow.asks)].sort());
  const before = slow.kept(), second = await slow.round(0) as { planLeft?: number };
  want('the next round goes on with the cells that were left', [true, undefined, IDS.length], [before > 0 && before < IDS.length, second.planLeft, slow.kept()]);
  // Cut in the middle of the plan: what it knew by then is on the disk.
  const perCell = 4_000, cuts: number[] = [];
  for (const cutAfterMs of Array.from({ length: 12 }, (_, i) => (i + 2) * 4 * perCell)) {
    const cut = judge();
    try { await cut.round(perCell, cutAfterMs, 600); } catch (e) { if (!(e instanceof Error) || e.message !== 'cut') throw e; cuts.push(cut.kept()); }
  }
  ctx.recorder.event('judge.cut-round', { left: first.planLeft, asked: slow.asks.length, cuts });
  want('a plan that is cut leaves its answers', [true, cuts], [cuts.some(n => n > 0 && n < IDS.length), cuts]);
  return failures.length ? simWorldFailure(failures.join(' ')) : { ok: true };
} }];
