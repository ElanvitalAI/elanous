// SIM-WORLD supervisors — VOICE-BUDGET-NOT-ACTIONS ⊕ ASSIGN-ACTIVE (대표 11-30 09:4x «보고용 목소리 예산이 손에게 하는 행동까지 막는다»
// · 09:5x «할 일 100개가 넘는데 손을 늘리거나 배정을 적극적으로 안 하는 구조»).
// Live 11-30 21:12Z~00:4xZ: hand-steward KPI idle_hands_with_ready_cells 7 for 3.5 h · 673 ticks · every hand answering a hint
// folded «[행정관 · 목소리 접힘: 예산 초과(6/h)]» · hints rotated across busy hands (265 assign rows) · LAND-AUTHOR-ATTRIBUTION
// (0.4.1 P0) 3 h without a writer. The scenes drive the REAL hand-steward body on the REAL runtime (both engines · the agent.yaml
// card and policies · the REAL kit/incident ledger and kit/outcome-check contracts) with only the outside faked (the hand pool ·
// the board · the claim door · mail · the LLM):
//   ASSIGN-ACTIVE-100   ready 100 · idle 7 hands that ignore hints (each holds a WIP elsewhere) but start when claimed for ·
//                       the report budget spent by OP → t0 7 hints · t10 7 claims (claim_after_hint_min 10 · max_per_tick 7) ·
//                       7 turns by t30 · KPI 0 · OP's 7th question folds, all 7 hand answers get a turn · contracts
//                       assign-claimed ×7 ⊕ claim-for-started ×7 registered
//   ASSIGN-ACTIVE-NEXT  a claimed hand with no turn for claim_start_min (10) → unclaim → the cell goes to the next free hand
//                       (hint → claim) · the dead hand is never re-paired inside claim_hold_min
//   ASSIGN-ACTIVE-FLOOR 4 idle hands whose claims all fail (WIP · exit 4) next to 10 ready cells → no incident before 30 min ·
//                       at 30 min ONE incident to GUARDIAN «증설이 아니라 배정 실패» (merged after, never a second)
//   VOICE-FOLD-INCIDENT no LLM: a hinted hand's answer folds → incident voice-action-folded:hand-steward (count 2 on a second
//                       answer) · an OP question that folds raises none
// Five seeds per scene, both engines. Expectations are independent literals (rule 11).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadIncidentPolicy, readIncidents, readReadbacks, type IncidentIo } from '../../../kit/incident/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, voiceAgent, type AgentBody, type AgentPorts, type TickReport, type VoiceLlm } from '../../../loop-agent/runtime.js';
import { cardFromCompiled, lintSupervisor, supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createBody as handBody, type Cell, type Hand, type HandStewardDeps, type Hint } from '../../../loop-agent/bodies/hand-steward.js';
import type { SimWorldEngine, SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const T0 = Date.parse('2026-11-30T01:00:00Z');
const at = (min: number): Date => new Date(T0 + min * 60_000);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

interface Rig { readonly p: AgentPorts; readonly io: IncidentIo }
function rig(root: string, llm: VoiceLlm | null = null): Rig {
  mkdirSync(root, { recursive: true });
  const policy = loadIncidentPolicy().policy;
  if (!policy) throw new Error('kit/incident policy.yaml refused');
  const io: IncidentIo = { stateRoot: root, policy };
  const posts: string[] = [];
  const p: AgentPorts = { memory: fileAgentMemory(root, 'hand-steward', 'OP'), post: (key) => { if (posts.includes(key)) return null; posts.push(key); return 900 + posts.length; },
    beat: () => undefined, llm, holdOn: () => null, incidents: io };
  return { p, io };
}
async function tick(engine: SimWorldEngine, body: AgentBody, p: AgentPorts, t: Date): Promise<TickReport> {
  const card = loadCard('hand-steward');
  if (engine === 'graph') return (await supervisorTick(card, body, p, t)).report;
  const c = lintSupervisor('hand-steward').compiled;
  if (!c) throw new Error('hand-steward agent.yaml refused');
  return tickAgent(cardFromCompiled(card, c), body, p, t, { policies: c.policies });
}
const voiceDeps = (body: AgentBody, p: AgentPorts, t: Date) => {
  const c = lintSupervisor('hand-steward').compiled;
  return { card: loadCard('hand-steward'), body, ports: p, now: t, ...(c ? { policies: c.policies } : {}) };
};
const scene = async (ctx: SimWorldScenarioContext, tag: string, body: (seed: number) => Promise<SimWorldScenarioOutcome | null>): Promise<SimWorldScenarioOutcome> => {
  for (const seed of [0, 1, 2, 3, 4].map(i => ctx.seed + i)) { const out = await body(seed); if (out) return out; }
  ctx.recorder.event(`sup:assign-active:${tag}`, { engine: ctx.engine, seeds: 5 });
  return { ok: true };
};

/** Hands that ignore a pull hint (each believes it holds a WIP) but start a turn when the steward claims for them and wakes
 *  them — except the `dead` ones (pane never turns). `claimRc4` = every claim door call answers «WIP 1 · exit 4». */
function world(seed: number, nHands: number, nCells: number, opts: { dead?: readonly string[]; claimRc4?: boolean; busy?: Record<string, number> } = {}) {
  const hands: Hand[] = Array.from({ length: nHands }, (_, i) => ({ seat: `HAND-S${seed}${String(i + 1).padStart(2, '0')}`, state: 'idle' as const, since: at(-40 - i).getTime() }));
  for (const [seat] of Object.entries(opts.busy ?? {})) { const i = hands.findIndex(h => h.seat === seat); if (i >= 0) hands[i] = { seat, state: 'working', cell: 'ELSEWHERE' }; }
  const cells: Cell[] = Array.from({ length: nCells }, (_, i) => ({ id: `AA-${seed}-${String(i + 1).padStart(3, '0')}`, title: `ready ${i + 1}`, status: 'yellow', priority: i % 3 ? 'P1' : 'P0', paths: ['docs/sim.md'] }));
  const hints: Record<string, Hint> = {}; const claims: string[] = []; const unclaims: string[] = []; const started: string[] = [];
  let mailN = 0;
  const startTurn = (seat: string, t: number): void => {
    if (opts.dead?.includes(seat)) return;
    const i = hands.findIndex(h => h.seat === seat); if (i < 0) return;
    const cell = cells.find(c => c.owner === seat)?.id;
    hands[i] = { seat, state: 'working', since: t, ...(cell ? { cell } : {}) }; started.push(seat);
  };
  let now = T0;
  const deps: HandStewardDeps = {
    readHands: () => hands.slice(), readCells: () => ({ version: '0.4.1', cells: cells.slice() }), readHints: () => ({ ...hints }),
    hint: (cell, seat) => { hints[cell] = { seat, until: new Date(now + 45 * 60_000).toISOString() }; },
    unhint: cell => { if (!hints[cell]) return false; delete hints[cell]; return true; },
    modelFor: () => ({ line: 'model: medium', tier: 'medium' }),
    post: () => ++mailN,
    wake: () => 'wake typed', // a hint wake: the hand reads it and answers «WIP» — no turn on the hinted cell
    claimFor: (seat) => {
      if (opts.claimRc4) return { ok: false, line: 'rc 4 — WIP 1: continue your active cell' };
      const cell = Object.entries(hints).find(([, h]) => h.seat === seat)?.[0];
      const c = cells.findIndex(x => x.id === cell && !x.owner);
      if (c < 0) return { ok: false, line: 'rc 3 — 일감 0' };
      cells[c] = { ...cells[c]!, owner: seat }; claims.push(`${cell}@${seat}`);
      return { ok: true, cell: cell!, line: 'work next' };
    },
    wakeClaimed: (seat) => { startTurn(seat, now); return 'wake typed'; },
    unclaim: (cell, seat) => { const c = cells.findIndex(x => x.id === cell && x.owner === seat); if (c < 0) return false; const { owner: _o, ...rest } = cells[c]!; void _o; cells[c] = rest; unclaims.push(`${cell}@${seat}`); return true; },
  };
  return { deps, hands, cells, hints, claims, unclaims, started, setNow: (t: Date) => { now = t.getTime(); }, freeHand: (seat: string, t: Date) => { const i = hands.findIndex(h => h.seat === seat); hands[i] = { seat, state: 'idle', since: t.getTime() }; } };
}

/** A fake LLM: answers with a fixed line and no command (the act path is the tick's — the voice only has to get a turn). */
const fakeLlm = (): VoiceLlm => ({ complete: async () => ({ model: 'sim', text: '{"reply":"확인 — 다음 틱에 짝을 다시 짓는다","actions":[]}' }) });
const vmsg = (id: number, from: string, t: Date) => ({ id, from, body: `#${id} 확인`, at: t.toISOString(), channel: 'mail', thread: `mail:${from}:${id}` });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ASSIGN-ACTIVE-100',
    title: 'hand-steward: ready 100 · idle 7 that ignore hints · report budget spent → t0 7 hints · t10 7 claims · 7 turns by t30 · KPI 0 · OP 7th folds · 7 hand answers get a turn · contracts assign-claimed ×7 ⊕ claim-for-started ×7',
    async run(ctx) {
      return scene(ctx, '100', async (seed) => {
        const root = join(ctx.universeRoot, `aa100-${ctx.engine}-${seed}`);
        const w = world(seed, 7, 100); const g = rig(root, fakeLlm());
        const body = handBody({ stateRoot: root, card: loadCard('hand-steward') }, w.deps);
        w.setNow(at(0));
        const r0 = await tick(ctx.engine, body, g.p, at(0));
        if (r0.kpi !== 7 || r0.acted.length !== 7 || !r0.acted.every(a => a.startsWith('assign:'))) return fail('t0-hints', `seed ${seed} ${ctx.engine}: kpi ${r0.kpi} acted ${JSON.stringify(r0.acted)}`);
        // the report budget (per_hour_max 6) spent by OP; the 7th OP question folds
        const up: boolean[] = [];
        for (let i = 0; i < 7; i++) up.push((await voiceAgent(voiceDeps(body, g.p, at(1)), vmsg(100 + i, 'OP', at(1)))).folded);
        if (!same(up, [false, false, false, false, false, false, true])) return fail('report-budget', `seed ${seed} ${ctx.engine}: OP folded ${JSON.stringify(up)}`);
        // every hinted hand answers («WIP — cannot take it») — the action conversation, outside the spent budget
        const handFolds: boolean[] = [];
        for (const [i, h] of w.hands.entries()) handFolds.push((await voiceAgent(voiceDeps(body, g.p, at(2)), vmsg(200 + i, h.seat, at(2)))).folded);
        if (!same(handFolds, [false, false, false, false, false, false, false])) return fail('action-answers-folded', `seed ${seed} ${ctx.engine}: ${JSON.stringify(handFolds)}`);
        w.setNow(at(5));
        const r5 = await tick(ctx.engine, body, g.p, at(5));
        if (r5.acted.length) return fail('t5-early', `seed ${seed} ${ctx.engine}: ${JSON.stringify(r5.acted)}`);
        w.setNow(at(10));
        const r10 = await tick(ctx.engine, body, g.p, at(10));
        if (r10.acted.length !== 7 || !r10.acted.every(a => a.startsWith('claim-for:')) || w.claims.length !== 7) return fail('t10-claims', `seed ${seed} ${ctx.engine}: acted ${JSON.stringify(r10.acted)} failed ${JSON.stringify(r10.failed)} claims ${w.claims.length}`);
        let last: TickReport = r10;
        for (const m of [15, 20, 25, 30]) { w.setNow(at(m)); last = await tick(ctx.engine, body, g.p, at(m)); }
        if (w.started.length !== 7 || new Set(w.started).size !== 7) return fail('turns', `seed ${seed} ${ctx.engine}: started ${JSON.stringify(w.started)}`);
        if (last.kpi !== 0 || last.acted.length) return fail('t30-kpi', `seed ${seed} ${ctx.engine}: kpi ${last.kpi} acted ${JSON.stringify(last.acted)}`);
        const contracts = readReadbacks(root).map(r => (r.expect as { contract?: string } | undefined)?.contract).filter(Boolean);
        const count = (id: string): number => contracts.filter(c => c === id).length;
        if (count('assign-claimed') !== 7 || count('claim-for-started') !== 7) return fail('contracts', `seed ${seed} ${ctx.engine}: assign-claimed ${count('assign-claimed')} claim-for-started ${count('claim-for-started')}`);
        if (readIncidents(g.io).some(i => i.key.startsWith('voice-action-folded:') || i.key.startsWith('assign-failure:'))) return fail('stray-incident', `seed ${seed} ${ctx.engine}: ${readIncidents(g.io).map(i => i.key).join(',')}`);
        return null;
      });
    },
  },
  {
    id: 'ASSIGN-ACTIVE-NEXT',
    title: 'hand-steward: a claimed hand with no turn for 10 min → unclaim → the cell goes to the next free hand (hint → claim → turn) · the dead hand is not re-paired inside the 45 min hold',
    async run(ctx) {
      return scene(ctx, 'next', async (seed) => {
        const root = join(ctx.universeRoot, `aanext-${ctx.engine}-${seed}`);
        const dead = `HAND-S${seed}01`; const third = `HAND-S${seed}02`; // the next hand: busy until t15
        const w = world(seed, 2, 1, { dead: [dead], busy: { [third]: 1 } }); const g = rig(root);
        const body = handBody({ stateRoot: root, card: loadCard('hand-steward') }, w.deps);
        const cell = `AA-${seed}-001`;
        const acted: string[][] = [];
        for (const m of [0, 10, 15, 20, 25, 35, 40]) {
          if (m === 15) w.freeHand(third, at(15));
          w.setNow(at(m)); acted.push((await tick(ctx.engine, body, g.p, at(m))).acted);
        }
        // t0 hint → longest-idle hand (the dead one, idle 40 min) · t10 claim · t20 no turn → unclaim · t25 hint the freed hand ·
        // t35 claim → turn
        const want = [[`assign:${cell}@${dead}`], [`claim-for:${cell}@${dead}`], [], [`unclaim:${cell}@${dead}`], [`assign:${cell}@${third}`], [`claim-for:${cell}@${third}`], []];
        if (!same(acted, want)) return fail('ladder', `seed ${seed} ${ctx.engine}: ${JSON.stringify(acted)} (want ${JSON.stringify(want)})`);
        if (!same(w.unclaims, [`${cell}@${dead}`]) || !same(w.started, [third])) return fail('handoff', `seed ${seed} ${ctx.engine}: unclaims ${JSON.stringify(w.unclaims)} started ${JSON.stringify(w.started)}`);
        if (w.cells[0]!.owner !== third) return fail('owner', `seed ${seed} ${ctx.engine}: ${w.cells[0]!.owner ?? 'none'}`);
        return null;
      });
    },
  },
  {
    id: 'ASSIGN-ACTIVE-FLOOR',
    title: 'hand-steward: 4 idle hands whose claims all fail (WIP · exit 4) next to 10 ready cells → no incident before 30 min · at 30 min ONE incident to GUARDIAN «증설이 아니라 배정 실패» · merged after',
    async run(ctx) {
      return scene(ctx, 'floor', async (seed) => {
        const root = join(ctx.universeRoot, `aafloor-${ctx.engine}-${seed}`);
        const w = world(seed, 4, 10, { claimRc4: true }); const g = rig(root);
        const body = handBody({ stateRoot: root, card: loadCard('hand-steward') }, w.deps);
        const seen: number[] = [];
        for (const m of [0, 10, 20, 25, 30, 40]) {
          w.setNow(at(m)); await tick(ctx.engine, body, g.p, at(m));
          seen.push(readIncidents(g.io).filter(i => i.key === 'assign-failure:idle-hands-with-ready-cells').length);
        }
        if (!same(seen, [0, 0, 0, 0, 1, 1])) return fail('floor-clock', `seed ${seed} ${ctx.engine}: ${JSON.stringify(seen)}`);
        const inc = readIncidents(g.io).find(i => i.key === 'assign-failure:idle-hands-with-ready-cells')!;
        if (inc.owner !== 'GUARDIAN' || !inc.meta.detail.startsWith('증설이 아니라 배정 실패 — 쉬는 손 4 · 준비 칸 10') || inc.meta.count !== 2) return fail('floor-incident', `seed ${seed} ${ctx.engine}: owner ${inc.owner} count ${inc.meta.count} detail ${inc.meta.detail.slice(0, 80)}`);
        return null;
      });
    },
  },
  {
    id: 'VOICE-FOLD-INCIDENT',
    title: 'no LLM: a hinted hand answer folds → incident voice-action-folded:hand-steward (count 2 on a second answer) · an OP question that folds raises none',
    async run(ctx) {
      return scene(ctx, 'fold', async (seed) => {
        const root = join(ctx.universeRoot, `aafold-${ctx.engine}-${seed}`);
        const w = world(seed, 2, 2); const g = rig(root, null);
        const body = handBody({ stateRoot: root, card: loadCard('hand-steward') }, w.deps);
        w.setNow(at(0)); await tick(ctx.engine, body, g.p, at(0));
        const op = await voiceAgent(voiceDeps(body, g.p, at(1)), vmsg(1, 'OP', at(1)));
        if (!op.folded || readIncidents(g.io).some(i => i.key === 'voice-action-folded:hand-steward')) return fail('op-incident', `seed ${seed} ${ctx.engine}: folded ${op.folded}`);
        const seat = w.hands[0]!.seat;
        const a1 = await voiceAgent(voiceDeps(body, g.p, at(2)), vmsg(2, seat, at(2)));
        const a2 = await voiceAgent(voiceDeps(body, g.p, at(3)), vmsg(3, seat, at(3)));
        const inc = readIncidents(g.io).filter(i => i.key === 'voice-action-folded:hand-steward');
        if (!a1.folded || !a2.folded || inc.length !== 1 || inc[0]!.meta.count !== 2 || inc[0]!.owner !== 'DSP') return fail('fold-incident', `seed ${seed} ${ctx.engine}: ${JSON.stringify(inc.map(i => [i.owner, i.meta.count]))}`);
        return null;
      });
    },
  },
];
