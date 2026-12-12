// WEAVE-DYNAMIC-ELAN sims (대표 12-11 23:0x «연합 엘란을 위브 안으로 어떻게 끌고 오나» · «시뮬레이션 많이»). Nine weave scenarios, each a
// literal weave (graph v2 shape · one «organ node» = kind subgraph · call organ:<id>@1) ⊕ a literal organ.yaml, driven through the real
// organ engine (organTick) on a seeded world (unit count · stage failures · a member going down · the captain going down), then
// projected through the real organ-event@1 mapping (organEvents) and the real stage reducer (foldStage). Every expectation is a
// rule written out here; the seeds only change the world, never the rule. Design = 내부 문서 `WEAVE-DYNAMIC-ELAN` §6.
//   W1 정본 불변     the organ run is handed a deep-frozen weave (a write would throw) · the engine emits no graph-edit move (arg-edit ·
//                    run-local append) and no graph.* event · the weave's canonical JSON is unchanged — organ-engine scope only; the
//                    runGraph integration (call: organ:<id>@1) is the follow-up scene WEAVE-ORGAN-RUNGRAPH
//   W2 단위 보존     every unit the boundary handed in comes back as done or left (disjoint · nothing lost)
//   W3 침묵 0        a member reported down is answered in the same tick by reap/rebind or a missing-organ row
//   W4 예산          the organ never launches more task Elans than budget.elan_runs_max
//   W5 경계 출구     the organ.yaml `boundary.exits` rule (kit/elan-organ/boundary.ts — the one the organ: resolver uses) on the engine's
//                    real memory note lands on a declared exit (done ⇔ nothing left) · runGraph integration = runner/organ-unit.test.ts
//   W6 사람 문       effects are classified by a closed type table (never a hand flag): execute · app-publish always external · notify
//                    external unless to: owner · store external when scope: shared. Every weave path from the organ node to an external
//                    node passes a human node — the one exception is a landing (execute action land · auto) behind a same-head verify
//                    gate. Negative scenes: unflagged effect · auto without a gate · notify to outside · auto order behind a gate · land
//                    behind a non-same-head verify
//   W7 무대 투영     the organ-event@1 lines are one organ · seq strictly rising · the stage folds them to «dissolved» with a captain seen
import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { shippedVerbCatalog } from '../../graph-runner/verb-catalog.js';
import { elanStagePolicy } from '../../work-canvas/elan-stage-policy.js';
import { foldStage, type StageState } from '../../work-canvas/elan-stage.js';
import { workCanvasPolicy } from '../../work-canvas/work-policy.js';
import { isOrganCall, parseOrganCall } from '../../graph-runner/runner/organ-unit.js';
import { organBoundaryExit, organBoundaryOf } from './boundary.js';
import { emptyBoard, organEvents, organTick, parseOrganSpec, withVerbCalls,
  type HandBoard, type OrganEventLine, type OrganFacts, type OrganMemoryNote, type OrganSpec, type OrganState } from './index.js';

const T0 = Date.parse('2026-12-11T15:00:00.000Z');
const TICK_MIN = 3; // one world tick = 3 minutes (the idle window of 120m closes inside MAX_TICKS)
const at = (t: number): Date => new Date(T0 + t * TICK_MIN * 60_000);
const CATALOG = shippedVerbCatalog().catalog;
const SEEDS = [1, 2, 3, 4, 5] as const;
const MAX_TICKS = 80; // 출처: 내부 문서 `WEAVE-DYNAMIC-ELAN` §5a — 80 ticks × 3 min covers the 120-min idle window

// ── the weave side (graph v2 shape · literal) ─────────────────────────────────────────────────────────────────────────────
interface WeaveNode { readonly id: string; readonly type?: string; readonly call?: string; readonly to?: 'owner' | 'outside'; readonly scope?: 'own' | 'shared'; readonly auto?: boolean; readonly action?: 'land' | 'order' | 'refund'; readonly gate?: 'same-head' }

/** W6's closed effect table — the class comes from the node type (⊕ notify.to · store.scope), never from a flag the author sets. */
export function isExternalEffect(n: WeaveNode): boolean {
  if (n.type === 'execute' || n.type === 'app-publish') return true;
  if (n.type === 'notify') return n.to !== 'owner';
  if (n.type === 'store') return n.scope === 'shared';
  return false;
}
interface WeaveEdge { readonly from: string; readonly to: string }
interface Weave { readonly id: string; readonly nodes: readonly WeaveNode[]; readonly edges: readonly WeaveEdge[]; readonly organExits: Readonly<Record<string, string>> }

/** The ONE auto exception (WEAVE-DYNAMIC-ELAN §4 · HQ landing train policy): an `execute` whose action is `land`, behind a verify
 *  node whose gate is `same-head`. Any other auto effect (an order · a refund · a publish) still needs a human node. */
const autoAllowed = (n: WeaveNode): boolean => n.auto === true && n.type === 'execute' && n.action === 'land';

/** W6: every path organ → external-effect node passes a `human` node — or, for the landing exception only, a same-head verify gate
 *  (DFS over the literal edges · cycles cut by a visited set). */
function humanGuardsEffects(w: Weave, organNode: string): string[] {
  const out = new Map<string, string[]>();
  for (const e of w.edges) out.set(e.from, [...(out.get(e.from) ?? []), e.to]);
  const byId = new Map(w.nodes.map(n => [n.id, n]));
  const leaks: string[] = [];
  const walk = (id: string, seen: Set<string>, gated: boolean): void => {
    for (const next of out.get(id) ?? []) {
      if (seen.has(next)) continue;
      const n = byId.get(next);
      if (!n) continue;
      if (n.type === 'human') continue; // guarded from here on
      if (isExternalEffect(n) && !(autoAllowed(n) && gated)) { leaks.push(`${organNode} → … → ${next}`); continue; }
      walk(next, new Set([...seen, next]), gated || (n.type === 'verify' && n.gate === 'same-head'));
    }
  };
  walk(organNode, new Set([organNode]), false);
  return leaks;
}

/** W5: the organ's dissolution note → the organ node's exit — the real boundary rule (organ.yaml `boundary.exits` · WEAVE-ORGAN-NODE). */
function exitOf(organYamlText: string, note: OrganMemoryNote): 'done' | 'needs-human' | 'failed' {
  const { boundary, errors } = organBoundaryOf(organYamlText);
  if (!boundary) throw new Error(`organ.yaml has no usable boundary: ${errors.join(' · ')}`);
  return organBoundaryExit(boundary, note);
}

// ── the organ side (literal organ.yaml · numbers in policies) ─────────────────────────────────────────────────────────────
const ORGAN_POLICIES = { priority: 3, per_role_max: 2, units_min: 1, window_min: 240, idle_min: 120, wall_min: 600, fresh_min: 30, max_edits: 2, zero: 0 }; // 출처: 내부 문서 `WEAVE-DYNAMIC-ELAN` §5a — scene world, organ.yaml literals
interface Dept { readonly role: string; readonly template: string; readonly isolation: 'none' | 'worktree' | 'pod'; readonly label: string }
const organYaml = (id: string, depts: readonly Dept[], runs: number): string => `
apiVersion: elanous/elan-organ@1
id: ${id}
title: ${id}
goal: weave scenario ${id}
level: live
priority: $policies.priority
members:
  - { role: convener, kind: resident, agent: dsp, duty: convene }
  - { role: doctor, kind: resident, agent: run-doctor, duty: reap }
${depts.map(d => `  - { role: ${d.role}, kind: task, template: ${d.template}, isolation: ${d.isolation}, max: $policies.per_role_max, label: "${d.label}", duty: ${d.role} }`).join('\n')}
form: { source: weave-boundary, units_at_least: $policies.units_min, window_min: $policies.window_min }
dissolve: { when_all_done: true, on_budget_exhausted: true, idle_min: $policies.idle_min }
budget: { elan_runs_max: $policies.runs_max, wall_min: $policies.wall_min }
members_fresh_min: $policies.fresh_min
captain: { order: [convener, ${depts.map(d => d.role).join(', ')}, doctor] }
verbs:
  - { verb: collect }
  - { verb: research }
  - { verb: make }
  - { verb: verify }
  - { verb: remember }
signals: { topics: [organ.formed, organ.split, organ.dissolved], subscribers: [convener, doctor] }
supervisor: { ref: run-doctor, arg: { max_edits: $policies.max_edits, allowed_kinds: [agent], authority: [repair, add-node] } }
contract:
  kpis: [{ name: organ_backlog, at_most: $policies.zero }, { name: organ_members_down, at_most: $policies.zero }]
  organs: { organ_backlog: [split, resplit], organ_members_down: [reap, rebind] }
policies: ${JSON.stringify({ ...ORGAN_POLICIES, runs_max: runs })}
boundary:
  inputs: { units_from: "$input.units", role_by: "$item.role" }
  outputs: { package: aggregate@1 }
  exits:
    done: "unitsLeft == 0"
    needs-human: "unitsLeft > 0 && unitsDone > 0"
    failed: "unitsDone == 0"
`;

interface Scenario { readonly id: string; readonly say: string; readonly depts: readonly Dept[]; readonly weave: Weave; readonly runs: number }
const d = (role: string, template: string, label: string, isolation: Dept['isolation'] = 'none'): Dept => ({ role, template, label, isolation });
/** weave with: trigger → prep → organ → (human?) → effect · organ exits wired · literal per scenario */
const weave = (id: string, nodes: WeaveNode[], edges: Array<[string, string]>): Weave =>
  ({ id, nodes, edges: edges.map(([from, to]) => ({ from, to })), organExits: { done: 'next', 'needs-human': 'ask', failed: 'failed' } });

export const SCENARIOS: readonly Scenario[] = [
  { id: 'research-organ', say: '이 주제 조사해서 위키로', runs: 8,
    depts: [d('collector', 'mission', 'Collect'), d('curator', 'mission', 'Curate'), d('checker', 'mission', 'Check'), d('writer', 'mice-analyst', 'Write')],
    weave: weave('research-to-wiki', [{ id: 'intake', type: 'extract' }, { id: 'organ', type: 'subgraph', call: 'organ:research-organ@1' },
      { id: 'cite', type: 'verify' }, { id: 'index', type: 'store' }, { id: 'tell', type: 'notify', to: 'owner' }],
    [['intake', 'organ'], ['organ', 'cite'], ['cite', 'index'], ['index', 'tell']]) },
  { id: 'stock-organ', say: '내 포트폴리오 장중 감시 · 주문은 내가 승인', runs: 10,
    depts: [d('technical', 'mission', 'Technical'), d('geopolitics', 'mission', 'Geopolitics'), d('flow', 'mission', 'Flow'), d('cross-asset', 'mission', 'Cross-asset')],
    weave: weave('portfolio-watch', [{ id: 'market', type: 'market-data' }, { id: 'organ', type: 'subgraph', call: 'organ:stock-organ@1' },
      { id: 'reco', type: 'decide' }, { id: 'approve', type: 'human' }, { id: 'order', type: 'execute', action: 'order' }, { id: 'tell', type: 'notify', to: 'owner' }],
    [['market', 'organ'], ['organ', 'reco'], ['reco', 'approve'], ['approve', 'order'], ['reco', 'tell']]) },
  { id: 'design-organ', say: '행사 안내 페이지 시안 두 개 비교해서', runs: 8,
    depts: [d('planner', 'mice-analyst', 'Plan'), d('designer', 'booth-designer', 'Design'), d('reviewer', 'mission', 'Review')],
    weave: weave('design-compare', [{ id: 'brief', type: 'extract' }, { id: 'organ', type: 'subgraph', call: 'organ:design-organ@1' },
      { id: 'pick', type: 'human' }, { id: 'publish', type: 'app-publish' }],
    [['brief', 'organ'], ['organ', 'pick'], ['pick', 'publish']]) },
  { id: 'appdev-organ', say: '이 기능 칸을 구현해서 착지까지', runs: 10,
    depts: [d('builder', 'dev-mission', 'Build', 'worktree'), d('reviewer', 'mission', 'Review'), d('verifier', 'mission', 'Verify')],
    weave: weave('feature-to-land', [{ id: 'claim', type: 'collect' }, { id: 'organ', type: 'subgraph', call: 'organ:appdev-organ@1' },
      { id: 'gate', type: 'verify', gate: 'same-head' }, { id: 'land', type: 'execute', action: 'land', auto: true }],
    [['claim', 'organ'], ['organ', 'gate'], ['gate', 'land']]) },
  { id: 'room-support-organ', say: '방에 들어온 고객 문의를 분류·답장 초안 · 환불은 사람', runs: 8,
    depts: [d('triage', 'mission', 'Triage'), d('drafter', 'mice-analyst', 'Draft'), d('checker', 'mission', 'Check')],
    weave: weave('room-support', [{ id: 'room', type: 'extract' }, { id: 'organ', type: 'subgraph', call: 'organ:room-support-organ@1' },
      { id: 'agent', type: 'human' }, { id: 'reply', type: 'notify', to: 'outside' }, { id: 'refund', type: 'execute', action: 'refund' }],
    [['room', 'organ'], ['organ', 'agent'], ['agent', 'reply'], ['agent', 'refund']]) },
  { id: 'content-organ', say: '긴 원고를 설명 영상 N편과 자막으로', runs: 12,
    depts: [d('splitter', 'mission', 'Split'), d('narrator', 'promo-video', 'Narrate', 'pod'), d('captioner', 'mission', 'Caption')],
    weave: weave('script-to-videos', [{ id: 'doc', type: 'extract' }, { id: 'organ', type: 'subgraph', call: 'organ:content-organ@1' },
      { id: 'review', type: 'human' }, { id: 'upload', type: 'app-publish' }],
    [['doc', 'organ'], ['organ', 'review'], ['review', 'upload']]) },
  { id: 'assistant-organ', say: '아침마다 메일·일정·문서 정리 · 보내기는 확인 뒤', runs: 8,
    depts: [d('mail', 'mission', 'Mail'), d('calendar', 'mission', 'Calendar'), d('docs', 'mice-analyst', 'Docs')],
    weave: weave('morning-assistant', [{ id: 'wake', type: 'collect' }, { id: 'organ', type: 'subgraph', call: 'organ:assistant-organ@1' },
      { id: 'brief', type: 'notify', to: 'owner' }, { id: 'confirm', type: 'human' }, { id: 'send', type: 'notify', to: 'outside' }],
    [['wake', 'organ'], ['organ', 'brief'], ['brief', 'confirm'], ['confirm', 'send']]) },
  { id: 'shared-organ', say: '팀 공용 엘란 — 구성원 누구든 요청 · 공용 버킷에 결과', runs: 10,
    depts: [d('intake', 'mission', 'Intake'), d('worker', 'mice-analyst', 'Work'), d('librarian', 'mission', 'File')],
    weave: weave('team-shared', [{ id: 'request', type: 'extract' }, { id: 'organ', type: 'subgraph', call: 'organ:shared-organ@1' },
      { id: 'owner', type: 'human' }, { id: 'bucket', type: 'store', scope: 'shared' }],
    [['request', 'organ'], ['organ', 'owner'], ['owner', 'bucket']]) },
  { id: 'selfdev-organ', say: '거절된 PR 묶음을 고쳐 ready 로 (본부 연방)', runs: 10,
    depts: [d('repairer', 'land-repair-task', 'Repair', 'worktree'), d('verifier', 'mission', 'Verify')],
    weave: weave('hq-land-repair', [{ id: 'refused', type: 'collect' }, { id: 'organ', type: 'subgraph', call: 'organ:selfdev-organ@1' },
      { id: 'pregate', type: 'verify', gate: 'same-head' }, { id: 'train', type: 'execute', action: 'land', auto: true }],
    [['refused', 'organ'], ['organ', 'pregate'], ['pregate', 'train']]) },
];

// ── the seeded world ──────────────────────────────────────────────────────────────────────────────────────────────────────
function prng(seed: number): () => number { let s = seed >>> 0 || 1; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }

interface RunResult { readonly spec: OrganSpec; readonly contractDefects: number[]; readonly backlogSilence: number[]; readonly note: OrganMemoryNote | null; readonly units: string[]; readonly events: OrganEventLine[]; readonly silent: string[]; readonly ticks: number; readonly stage: StageState; readonly asks: number; readonly moveKinds: Set<string> }

const deepFreeze = <T>(o: T): T => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; };

/** The boundary adapter (draft of the organ: resolver): it reads the organ node of a frozen weave, then drives the organ. */
export async function runScenario(sc: Scenario, seed: number, weaveDoc: Weave): Promise<RunResult> {
  // the resolver's own call grammar (graph-runner/runner/organ-unit.ts) reads the organ node
  const organNode = weaveDoc.nodes.find(n => isOrganCall(n.call));
  if (!organNode || parseOrganCall(organNode.call!)?.id !== sc.id) throw new Error(`${sc.id}: the weave has no organ node for ${sc.id}`);
  const contractDefects: number[] = [];
  const backlogSilence: number[] = [];
  const moveKinds = new Set<string>();
  const r = prng(seed * 7919 + sc.id.length);
  const parsed = parseOrganSpec(organYaml(sc.id, sc.depts, sc.runs));
  if (!parsed.spec) throw new Error(`${sc.id}: ${parsed.errors.join(' · ')}`);
  const spec: OrganSpec = withVerbCalls(parsed.spec, CATALOG);
  const nUnits = 3 + Math.floor(r() * 5); // 3..7 units over the departments
  const units = Array.from({ length: nUnits }, (_, i) => ({ id: `${sc.id.split('-')[0]}-${i + 1}`, since: at(-5).toISOString(), role: sc.depts[i % sc.depts.length]!.role }));
  const finished = new Set<string>();
  const downAt = 1 + Math.floor(r() * 4); // one task Elan dies once
  const captainDownAt = 2 + Math.floor(r() * 4);
  const failP = 0.03 + r() * 0.05; // a stage fails 3–8% of the time
  let state: OrganState | null = null; let board: HandBoard = emptyBoard();
  const events: OrganEventLine[] = []; const silent: string[] = []; let note: OrganMemoryNote | null = null; let killed = false; let asks = 0;
  const lastVerb = spec.verbs.length - 1;
  let t = 0;
  for (; t < MAX_TICKS && !note; t++) {
    const running = (state?.slots ?? []).filter(s => s.status === 'running');
    const stages: Record<string, 'done' | 'failed'> = {};
    const members: Record<string, 'up' | 'down'> = { convener: t >= captainDownAt && t < captainDownAt + 3 ? 'down' : 'up', doctor: 'up' };
    let downSlot: string | null = null;
    if (!killed && t >= downAt && running.length) { downSlot = running[Math.floor(r() * running.length)]!.id; members[downSlot] = 'down'; killed = true; }
    for (const s of running) {
      if (s.id === downSlot) continue;
      const ok = r() >= failP;
      stages[s.id] = ok ? 'done' : 'failed';
      if (ok && s.verb === lastVerb) for (const u of s.units) finished.add(u); // the source stops listing a unit whose last verb is done
    }
    const facts: OrganFacts = { pending: units.filter(u => !finished.has(u.id)), members, stages, hands: null,
      headroom: Object.fromEntries(running.map((s, i) => [s.id, (i + 1) / (running.length + 1)])) };
    const before = state;
    const res = await organTick(spec, state, facts, board, at(t));
    state = res.state; board = res.board;
    if (res.contract) {
      contractDefects.push(res.contract.defects);
      backlogSilence.push(res.contract.records.filter(rec => rec.kind === 'silence' && rec.kpi === 'organ_backlog').length);
    }
    for (const m of res.moves) moveKinds.add(m.kind);
    if (downSlot) {
      const answered = res.moves.some(m => (m.kind === 'reap' || m.kind === 'rebind') && m.slot === downSlot) || res.missing.length > 0
        || (res.contract?.records ?? []).some(x => x.kind !== 'action' && /reap|rebind/u.test(JSON.stringify(x)));
      if (!answered) silent.push(`t${t} ${downSlot}`);
    }
    const slotRole = (slot: string): string | null => state!.slots.find(s => s.id === slot)?.role ?? before?.slots.find(s => s.id === slot)?.role ?? null;
    events.push(...organEvents(res.moves, { spec, gen: Math.max(1, state.generation), at: at(t).toISOString(), seq0: events.length, slotRole,
      units: units.map(u => ({ id: u.id, role: u.role })) }));
    // the live driver's part (live.ts · store.ts): a blocked unit gets its owner card — the weave sees human.needed at the boundary
    for (const [unit, u] of Object.entries(state.units)) {
      if (!u.retry?.blocked || u.retry.notification) continue;
      u.retry.notification = `ask:${sc.id}:${unit}`; asks += 1;
      events.push({ v: 1, seq: events.length + 1, at: at(t).toISOString(), organ: sc.id, gen: Math.max(1, state.generation), type: 'human.needed', node: unit, decisionId: u.retry.notification, say: `${unit} is blocked — the owner decides.` });
    }
    note = res.note;
  }
  const stage = foldStage(events, elanStagePolicy(workCanvasPolicy()));
  return { spec, contractDefects, backlogSilence, note, units: units.map(u => u.id), events, silent, ticks: t, stage, asks, moveKinds };
}

const canon = (w: Weave): string => createHash('sha256').update(JSON.stringify(w)).digest('hex');

// ── the scenes ────────────────────────────────────────────────────────────────────────────────────────────────────────────
const table: Record<string, { pass: number; total: number; exits: Record<string, number>; asks: number; resplits: number; reelections: number; elans: number }> = {};

for (const sc of SCENARIOS) {
  test(`W6 ${sc.id}: every weave path from the organ node to an external effect (type table) passes a human node or, for auto, a verify gate`, () => {
    expect(humanGuardsEffects(sc.weave, 'organ')).toEqual([]);
    const organ = sc.weave.nodes.find(n => n.id === 'organ')!;
    expect(organ.type).toBe('subgraph'); // new kind 0 — the organ node is a unit call
    expect(organ.call).toBe(`organ:${sc.id}@1`);
  });

  for (const seed of SEEDS) {
    test(`WEAVE-ELAN organ-engine ${sc.id} seed ${seed}: «${sc.say}» — W1 W2 W3 W4 W5(boundary rule) W7`, async () => {
      const key = sc.id; table[key] ??= { pass: 0, total: 0, exits: {}, asks: 0, resplits: 0, reelections: 0, elans: 0 }; table[key].total += 1;
      const frozen = deepFreeze(structuredClone(sc.weave));
      const h0 = canon(frozen);
      const res = await runScenario(sc, seed, frozen);
      // W1 — the organ engine does not edit the weave: frozen input · no graph-edit move · no graph.* line · same canonical JSON
      expect(canon(frozen)).toBe(h0);
      expect([...res.moveKinds].filter(k => k === 'arg-edit')).toEqual([]);
      expect(res.events.filter(e => e.type.startsWith('graph.'))).toEqual([]);
      // the organ dissolved inside the tick bound (memory note written)
      expect(res.note).not.toBeNull();
      const note = res.note!;
      // W2 — units conserved
      const done = new Set(note.unitsDone); const left = new Set(note.unitsLeft);
      expect([...done].filter(u => left.has(u))).toEqual([]);
      expect([...done, ...left].sort()).toEqual([...res.units].sort());
      // W3 — no silence on a death
      expect(res.silent).toEqual([]);
      // W4 — budget held
      expect(note.taskElans).toBeLessThanOrEqual(sc.runs);
      // W5 — the DRAFT boundary rule on the engine's real note lands on a declared exit; done ⇔ nothing left
      const exit = exitOf(organYaml(sc.id, sc.depts, sc.runs), note);
      expect(Object.keys(sc.weave.organExits)).toContain(exit);
      expect(exit === 'done').toBe(note.unitsLeft.length === 0);
      // W7 — the stage projection: one organ · seq strictly rising · dissolved · a captain was seen
      expect(new Set(res.events.map(e => e.organ))).toEqual(new Set([sc.id]));
      for (let i = 1; i < res.events.length; i++) expect(res.events[i]!.seq).toBeGreaterThan(res.events[i - 1]!.seq);
      expect(res.events.some(e => e.type === 'captain.elected')).toBe(true);
      expect(res.events.at(-1)?.type === 'organ.dissolved' || res.events.some(e => e.type === 'organ.dissolved')).toBe(true);
      expect(res.stage.organ).toBe(sc.id);
      expect(res.stage.phase).toBe('dissolved');
      const row = table[key]; row.pass += 1; row.exits[exit] = (row.exits[exit] ?? 0) + 1; row.asks += res.asks;
      row.resplits += note.resplits; row.reelections += note.reelections; row.elans += note.taskElans;
    });
  }
}

test('W6 negative scenes: the type table catches effects nobody flagged', () => {
  const organ: WeaveNode = { id: 'organ', type: 'subgraph', call: 'organ:stock-organ@1' };
  // an execute straight after the organ (no flag on it anywhere)
  expect(humanGuardsEffects(weave('n1', [organ, { id: 'order', type: 'execute', action: 'order' }], [['organ', 'order']]), 'organ')).toEqual(['organ → … → order']);
  // auto without a verify gate on the path
  expect(humanGuardsEffects(weave('n2', [organ, { id: 'land', type: 'execute', action: 'land', auto: true }], [['organ', 'land']]), 'organ')).toEqual(['organ → … → land']);
  // a notify with no audience declared is outside by default · a shared store too · one guarded branch does not cover another
  expect(humanGuardsEffects(weave('n3', [organ, { id: 'mail', type: 'notify' }, { id: 'ok', type: 'human' }, { id: 'pub', type: 'store', scope: 'shared' }],
    [['organ', 'mail'], ['organ', 'ok'], ['ok', 'pub']]), 'organ')).toEqual(['organ → … → mail']);
  // auto is the landing exception only: a real-trade order marked auto behind a same-head verify is still a leak
  expect(humanGuardsEffects(weave('n4', [organ, { id: 'gate', type: 'verify', gate: 'same-head' }, { id: 'order', type: 'execute', action: 'order', auto: true }],
    [['organ', 'gate'], ['gate', 'order']]), 'organ')).toEqual(['organ → … → order']);
  // a land behind a verify that is not the same-head gate is a leak
  expect(humanGuardsEffects(weave('n5', [organ, { id: 'check', type: 'verify' }, { id: 'land', type: 'execute', action: 'land', auto: true }],
    [['organ', 'check'], ['check', 'land']]), 'organ')).toEqual(['organ → … → land']);
  // a land behind the same-head gate passes · notify to the owner is internal
  expect(humanGuardsEffects(weave('p1', [organ, { id: 'gate', type: 'verify', gate: 'same-head' }, { id: 'land', type: 'execute', action: 'land', auto: true }, { id: 'tell', type: 'notify', to: 'owner' }],
    [['organ', 'gate'], ['gate', 'land'], ['organ', 'tell']]), 'organ')).toEqual([]);
});

test('WEAVE-ELAN pass-rate table (9 scenarios × 5 seeds)', () => {
  const rows = Object.entries(table).map(([k, v]) => `${k} ${v.pass}/${v.total} exits ${JSON.stringify(v.exits)} asks ${v.asks} resplits ${v.resplits} reelections ${v.reelections} elans ${v.elans}`);
  // printed for the design doc's table (§6c) — the scenes above are the proof; this line only reports
  console.log(`[weave-elan-union]\n${rows.join('\n')}`);
  expect(Object.keys(table).length).toBe(SCENARIOS.length);
});
