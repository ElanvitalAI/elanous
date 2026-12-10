// SIM-WORLD supervisors · CONFLICT-REWORK-AUTO-DISPATCH (OP 12-09 · LAND-30 funnel) — a GREEN PR the repair lane left as
// «semantic conflict — the author reworks» reaches the fleet through the real cell door, with no author acting.
// Before: every LAND-REPAIR add died at the door (core-edge-proof · Incomplete contract: sim, edges, universe) → 158 heads idle.
// Scene: one tick of repairCellPass over a merge-conflict refusal, `add` = the real checklist cell door; then the live
// fleet-conductor policy reads the new id as a land-repair goal on that PR. Edge: the same refusal without the contract is
// refused at the door (the old failure stays pinned as the counter-example).
// CONFLICT-REWORK-SKIP-VERDICT (OP 12-10 02:58 · 24 conflict PRs reworked by hand): part 2 — a batch of plain rework verdicts
// (`skip · merge-conflict` · next = author · NO finisher job) → one LAND-REPAIR cell each; the id already on another board is
// re-registered on the current board («reused», was add-failed «다른 판에 이미 있는 칸» every tick); a closed PR and a verdict on
// an older head get no cell.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { kindOf, parseFleetConductorPolicy, repairPrOf } from '../../../kit/fleet-conductor/index.js';
import type { PrInfo, TickResult } from '../../../land-graph/land-graph.js';
import { loadRepairCellPolicy, repairCellPass } from '../../../land-graph/repair-cell.js';
import { cellDoor, type ChecklistAddInput } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const red = (diff: string) => ({ ok: false as const, reason: 'conflict-rework-auto-dispatch', diff });
const origin = { by: 'generator', generator: 'land-graph', purpose: 'work' } as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONFLICT-REWORK-AUTO-DISPATCH',
  title: 'A semantic-conflict rework head with a gone author becomes a fleet land-repair goal (cell door accepts the contract)',
  async run(ctx) {
    const n = 44000 + ctx.seed;
    const pr: PrInfo = { number: n, head: `${n}`.padEnd(40, 'e'), base: 'main', draft: false, state: 'OPEN', title: `feat: thing ${n}`, author: 'capsule-gone', files: ['src/a.ts'], headRef: `capsule/thing-${n}` };
    const decisions: TickResult['decisions'] = [{ pr: n, head: pr.head, action: 'skip', cls: 'merge-conflict',
      why: 'repair lane: semantic conflict — the author reworks (own-file hunks left: src/a.ts)', next: { owner: 'land-graph', action: 'finisher refresh' } }];
    const added: ChecklistAddInput[] = [];
    const deps = { policy: loadRepairCellPolicy, board: () => ({ version: '9.9.9', ids: new Set<string>() }),
      add: (_v: string, input: ChecklistAddInput) => { cellDoor({ ...input, origin }); added.push(input); } };
    // the finisher (smart-merge refresh) ended in conflict on this head — its path is exhausted
    const jobs = [{ pr: n, head: pr.head, kind: 'refresh' as const, state: 'conflict' as const, at: '2026-12-09T12:00:00Z', why: 'LLM capsule left the conflict unresolved' }];
    const tick = repairCellPass(deps, decisions, new Map([[n, pr]]), jobs, true);
    const out = tick.outcomes[0];
    if (out?.action !== 'added' || added[0]?.id !== `LAND-REPAIR-${n}`) return red(JSON.stringify(tick));
    if (!added[0].contract || added[0].contract.core[0]?.proof.ref !== `supervisors/GOAL-LAND-REPAIR-${n}-PROOF`) return red(JSON.stringify(added[0].contract));
    const fleet = parseFleetConductorPolicy(parse(readFileSync(resolve(REPO, 'graphs/policies/fleet-conductor.yaml'), 'utf8')));
    if (kindOf(added[0].id, fleet) !== 'land-repair' || repairPrOf(added[0].id, fleet) !== n) return red(`fleet reads ${kindOf(added[0].id, fleet)} #${repairPrOf(added[0].id, fleet)}`);
    // edge (pinned): the pre-fix cell — no contract — is still refused at the door
    let refused = '';
    try { const { contract: _c, ...bare } = added[0]; cellDoor({ ...bare, origin }); } catch (e) { refused = String(e); }
    if (!refused.includes('core-edge-proof')) return red(`contract-less cell passed the door: ${refused}`);
    ctx.recorder.event('conflict-rework-auto-dispatch', { pr: n, cell: added[0].id, fleetKind: 'land-repair' });

    // part 2 · CONFLICT-REWORK-SKIP-VERDICT: 3 rework verdicts + 1 whose id lives on another board · edges: closed · newer head.
    const mk = (k: number, o: Partial<PrInfo> = {}): PrInfo => ({ number: k, head: `${k}`.padEnd(40, 'f'), base: 'main', draft: false, state: 'OPEN', title: `feat: rework ${k}`, author: 'capsule-gone', files: ['src/b.ts'], headRef: `capsule/rework-${k}`, ...o });
    const base = 45000 + ctx.seed * 10;
    const batch = [mk(base + 1), mk(base + 2), mk(base + 3), mk(base + 4), mk(base + 5, { state: 'CLOSED' }), mk(base + 6)];
    const verdict = (p: PrInfo, head = p.head): TickResult['decisions'][number] => ({ pr: p.number, head, action: 'skip', cls: 'merge-conflict',
      why: 'repair lane: semantic conflict — the author reworks (merge-conflict 1× in 2h · normal · own-file hunks left: src/b.ts)', next: { owner: 'author', action: 'rework the semantic conflict (repair lane case · LAND-REPAIR cell)' } });
    const d2 = [...batch.slice(0, 5).map(p => verdict(p)), verdict(batch[5]!, 'a'.repeat(40))]; // #6's verdict is for an older head
    const otherBoard = new Set([`LAND-REPAIR-${base + 4}`]); // an older release board holds this id
    const added2: ChecklistAddInput[] = [];
    const deps2 = { policy: loadRepairCellPolicy, board: () => ({ version: '9.9.10', ids: new Set<string>() }),
      add: (_v: string, input: ChecklistAddInput, o?: { reuse?: boolean }) => {
        if (otherBoard.has(input.id) && !o?.reuse) throw new Error(`다른 판에 이미 있는 칸: ${input.id}`);
        cellDoor({ ...input, origin }); added2.push(input);
      } };
    const tick2 = repairCellPass(deps2, d2, new Map(batch.map(p => [p.number, p])), [], true);
    const got = tick2.outcomes.map(o => `${o.pr}:${o.action}`).join(' ');
    const want = [`${base + 1}:added`, `${base + 2}:added`, `${base + 3}:added`, `${base + 4}:reused`, `${base + 5}:skip`].join(' ');
    if (got !== want) return red(`skip-verdict batch: ${got} (want ${want})`);
    if (added2.map(i => i.id).join(',') !== [1, 2, 3, 4].map(i => `LAND-REPAIR-${base + i}`).join(',')) return red(`added ${added2.map(i => i.id)}`);
    if (added2.some(i => i.contract?.contract !== 'goal-contract@1' || !i.body?.includes('repair lane rework verdict'))) return red('a rework cell lacks its contract or its rework dead end');
    ctx.recorder.event('conflict-rework-skip-verdict', { added: 3, reused: 1, skipped: ['closed', 'older-head'] });

    // part 3 · CONFLICT-REWORK-CLS-GAPS: a train-pretsc head and a vanished head each reach one owner action.
    const gap = 46000 + ctx.seed;
    const pre = mk(gap + 1), gone = mk(gap + 2), laterGreen = mk(gap + 3), already = mk(gap + 4);
    const clsSkip = (p: PrInfo, cls: 'tsc-preflight' | 'content-vanished', head = p.head): TickResult['decisions'][number] => ({
      pr: p.number, head, action: 'skip', cls,
      why: cls === 'tsc-preflight' ? 'repair lane: train-pretsc failed' : 'repair lane: own diff empty after merging main',
      next: { owner: 'author', action: cls === 'tsc-preflight' ? 'fix the standalone typecheck (repair lane case · LAND-REPAIR cell)' : 'close the PR (its own diff is empty after merging main · repair lane does not close it)' },
    });
    const d3 = [clsSkip(pre, 'tsc-preflight'), clsSkip(gone, 'content-vanished'), clsSkip(laterGreen, 'tsc-preflight', 'e'.repeat(40)), clsSkip(already, 'content-vanished')];
    const added3: ChecklistAddInput[] = [];
    const tick3 = repairCellPass({
      policy: loadRepairCellPolicy,
      board: () => ({ version: '9.9.11', ids: new Set([`LAND-REPAIR-${gap + 4}`]) }),
      add: (_v: string, input: ChecklistAddInput) => { cellDoor({ ...input, origin }); added3.push(input); },
    }, d3, new Map([pre, gone, laterGreen, already].map(p => [p.number, p])), [], true);
    const got3 = tick3.outcomes.map(o => `${o.pr}:${o.action}:${o.id ?? ''}`).join(' ');
    const want3 = `${gap + 1}:added:LAND-REPAIR-${gap + 1} ${gap + 2}:added:LAND-REPAIR-${gap + 2} ${gap + 4}:skip:`;
    if (got3 !== want3) return red(`cls-gaps: ${got3} (want ${want3})`);
    if (added3.map(i => i.id).join(',') !== `LAND-REPAIR-${gap + 1},LAND-REPAIR-${gap + 2}`) return red(`cls-gaps added ${added3.map(i => i.id)}`);
    ctx.recorder.event('conflict-rework-cls-gaps', { pretsc: `LAND-REPAIR-${gap + 1}`, vanished: `LAND-REPAIR-${gap + 2}`, skipped: ['later-green', 'already-on-board'] });
    return { ok: true };
  },
}];
