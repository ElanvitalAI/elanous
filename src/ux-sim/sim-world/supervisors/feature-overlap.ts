// SIM-WORLD supervisors · FEATURE-OVERLAP-MAP ⊕ PIN-LIVENESS (대표 11-29 22:1x «미리 파일 겹침이 감지 가능하지 않나 · 초기 단계부터 착지
// 단계로 올수록 진해지는 개념» · 22:2x «맵만 계속 칠해져 있으면 지금 draft PR 과 같은 사태» · 22:3x «시뮬레이션 검증 충분하게»).
// A REAL git repo per seed (a temp dir · real commits · a real linked worktree) under the REAL kits: kit/feature-overlap (map ·
// git readers · act) · kit/pin-liveness (decay · end rituals · git debris planners) · kit/incident ⊕ kit/case-ledger (notices ·
// clash card · abandon cases on a scene state root) · kit/lane-pins (the runtime pin file on the scene state root). No shadow:
// every planned item runs in the same step.
//   O1 stage rises → weight rises: #A × #B both pr-opened (files) < A ready (files) < both ready (real merge-tree conflict →
//      strong) < both in the landing queue
//   O2 a predicted-only overlap fades: cells P and Q both name the same path at claim (weak) · Q's hand starts a real
//      worktree diff on another path → the edge is gone
//   O3 a real merge-tree conflict between two queued heads → strong → serialize-pair: ONE runtime pin in landing order (A first)
//   O4 serial landing: A lands on main (a real merge) → the pair leaves the map → the strong case settles · B now conflicts
//      with main (merge-tree) — the land graph's smart-merge ladder takes it next (that ladder is its own world)
//   O5 medium pairs are recorded only (대표 11-29 22:3x «알림으로 해결될 일 아님»): #C × #D (pr-opened, same file) is a medium edge
//      with next = record-only · no overlap mail in the whole scene (A×B was medium at S1 too — then it rose to strong)
//   O6 a semantic clash: two cells citing the same decision with a shared changed symbol (clean merge) → ONE clash card
//   O7 liveness: P's tab closes → P leaves the map at once (its edges with it) · C and D stop (no push) → decay → abandon →
//      PR triage cases (c · no mail) · Q's hand stops → abandon → the cell goes back through the door · C pushes again → weight
//      back → its abandon case settles
//   O8 git debris (plan only): an expired worktree → the return-ritual plan (archive first: unpushed) · a closed PR's branch
//      with no own commits → delete plan · a special ref with own commits → archive-ref plan · nothing is removed
// Two engines: legacy = the kit functions in order (overlapPlan → runOverlapItem) · graph = the REAL train-manager loop agent
// tick (src/loop-agent/bodies/train-manager.ts via tickAgent · agent.yaml card rights · max_per_tick) over the same map.
// Expected values are literals or counted from how the world was built (rule 11). Seats are scene names (HAND-nn), no real seats.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readCases } from '../../../kit/case-ledger/index.js';
import { OVERLAP_DOMAIN, overlapPlan, runOverlapItem, type OverlapActPorts } from '../../../kit/feature-overlap/act.js';
import { headSymbols, mergeTreeConflicts, spawnGit, worktreeDiff } from '../../../kit/feature-overlap/git.js';
import { buildOverlapMap, parseOverlapPolicy, type FeatureNode, type OverlapMap, type OverlapPolicy } from '../../../kit/feature-overlap/index.js';
import { loadIncidentPolicy, raise, type IncidentNotice } from '../../../kit/incident/index.js';
import { openCase, moveCase } from '../../../kit/case-ledger/index.js';
import { putRuntimePin, readRuntimePins } from '../../../kit/lane-pins/index.js';
import { parseLivenessPolicy, planRef, planWorktree, refSpec, sweepPins, worktreeSpec, type LivenessPolicy } from '../../../kit/pin-liveness/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
// 출처: #40886 (FEATURE-OVERLAP-MAP literal policy) ⊕ HOT-FILE-SPLIT-FROM-OVERLAP hot_file_split block (src/kit/feature-overlap/policy.yaml)
const HOT_SPLIT_RULES = 'hot_file_split: { window_days: 7, levels: [medium, strong], min_weight_sum: 1.5, min_days: 3, min_pairs: 2, owner: TC, priority: P2, max_cells_per_tick: 2 }\n';

const MIN = 60_000;
const T0 = Date.parse('2026-11-29T12:00:00.000Z');
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// The scene's own rule numbers (literals · rule 11 — the shipped YAML is not the expectation source).
const POLICY: OverlapPolicy = parseOverlapPolicy(`schema: feature-overlap-policy/1
stage_weight: { claimed: 0.15, wip: 0.5, pr-opened: 0.7, ready: 0.9, landing-queue: 1 }
kind_weight: { concept: 0.3, file: 1, symbol: 1.5, conflict: 3 }
level_min: { weak: 0.005, medium: 0.2, strong: 2 }
notice_severity: P2
clash_severity: P1
notice_clock_min: 240
max_nodes: 200
merge_tree_pairs_max: 40
symbol_heads_max: 30
fetch_heads_max: 10
git_timeout_ms: 30000
${HOT_SPLIT_RULES}`);
const LIVENESS: LivenessPolicy = parseLivenessPolicy(`schema: pin-liveness-policy/1
kinds:
  overlap.claimed:       { grace_min: 60,   half_life_min: 60,   suspect_below: 0.25, unknown_weight: 0.5 }
  overlap.wip:           { grace_min: 60,   half_life_min: 90,   suspect_below: 0.25, unknown_weight: 0.5 }
  overlap.pr-opened:     { grace_min: 360,  half_life_min: 360,  suspect_below: 0.25, unknown_weight: 0.5 }
  overlap.ready:         { grace_min: 720,  half_life_min: 720,  suspect_below: 0.25, unknown_weight: 0.5 }
  overlap.landing-queue: { grace_min: 1440, half_life_min: 1440, suspect_below: 0.25, unknown_weight: 1 }
  worktree:              { grace_min: 1440, half_life_min: 1440, suspect_below: 0.25, unknown_weight: 1 }
  branch:                { grace_min: 4320, half_life_min: 2880, suspect_below: 0.25, unknown_weight: 1 }
  ref:                   { grace_min: 1440, half_life_min: 1440, suspect_below: 0.25, unknown_weight: 1 }
`);
const PIN_TTL_MIN = 120; // not-policy: the scene's own pin TTL (the live TTL is the train-manager agent.yaml pin_ttl_min)
const T = 30_000; // not-policy: git timeout of the scene

// ── the real git world ────────────────────────────────────────────────────────────────────────────────────────────────
const FOO = (op: string) => `export function foo(x: number): number {\n  const y = x ${op};\n  return y;\n}\n`;
const BAR = (first: string, last: string) => `export function bar(): number {\n  const a = ${first};\n${Array.from({ length: 12 }, (_, i) => `  const k${i} = ${i};\n`).join('')}  const z = ${last};\n  return a + z;\n}\n`;

function git(repo: string, ...args: string[]): string {
  const r = spawnGit(repo, args, T);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed`);
  return r.out.trim();
}
function commitOn(repo: string, from: string, files: Record<string, string>, msg: string): string {
  git(repo, 'checkout', '-q', '--detach', from);
  for (const [p, body] of Object.entries(files)) { mkdirSync(join(repo, p, '..'), { recursive: true }); writeFileSync(join(repo, p), body); }
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', msg);
  return git(repo, 'rev-parse', 'HEAD');
}

interface World {
  readonly seed: number; readonly repo: string; readonly state: string; readonly wt: string;
  readonly n: { A: number; B: number; C: number; D: number; E: number; F: number };
  readonly heads: Record<string, string>; main: string;
  readonly f: { a: string; b: string; c: string; d: string; e: string };
  readonly mails: IncidentNotice[]; readonly releases: string[]; readonly decision: string;
  readonly last: Record<string, number>;
}

function makeWorld(seed: number, root: string): World {
  const r = rng(seed);
  const dir = ['core', 'land', 'kit', 'msg', 'els'][Math.floor(r() * 5)]!;
  const f = { a: `src/${dir}/a${seed}.ts`, b: `src/${dir}/b${seed}.ts`, c: `src/${dir}/c${seed}.ts`, d: `src/${dir}/d${seed}.ts`, e: `src/${dir}/e${seed}.ts` };
  const base = 41_000 + seed * 10 + Math.floor(r() * 5);
  const n = { A: base, B: base + 1, C: base + 2, D: base + 3, E: base + 4, F: base + 5 };
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main'); git(repo, 'config', 'user.email', 'sim@example.invalid'); git(repo, 'config', 'user.name', 'sim');
  git(repo, 'config', 'commit.gpgsign', 'false');
  for (const [p, body] of Object.entries({ [f.a]: FOO('+ 1'), [f.b]: BAR('1', '2'), [f.c]: 'export const c = 1;\n', [f.d]: 'export const d = 1;\n' })) { mkdirSync(join(repo, p, '..'), { recursive: true }); writeFileSync(join(repo, p), body); }
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'main');
  const main = git(repo, 'rev-parse', 'HEAD');
  const heads: Record<string, string> = {
    A: commitOn(repo, main, { [f.a]: FOO('+ 2') }, 'A'),
    B: commitOn(repo, main, { [f.a]: FOO('* 2') }, 'B'),                    // same line as A → a real conflict
    C: commitOn(repo, main, { [f.c]: 'export const c = 2;\n' }, 'C'),
    D: commitOn(repo, main, { [f.c]: 'export const c = 3;\n// d\n' }, 'D'),
    E: commitOn(repo, main, { [f.b]: BAR('10', '2') }, 'E'),                  // bar() first line
    F: commitOn(repo, main, { [f.b]: BAR('1', '20') }, 'F'),                  // bar() last line → merges clean, same symbol
  };
  git(repo, 'checkout', '-q', 'main');
  // Q's hand worktree (a real linked worktree) with an untracked real change on another path than its cell predicted
  const wt = join(root, 'hand-q');
  git(repo, 'worktree', 'add', '-q', '-b', `hand-q/Q-${seed}`, wt, 'main');
  const state = join(root, 'state'); mkdirSync(state, { recursive: true });
  return { seed, repo, state, wt, n, heads, main, f, mails: [], releases: [], decision: `D-${70 + seed}`, last: {} };
}

// ── nodes per step (the scene plays the ledgers; git facts come from the real repo) ─────────────────────────────────────
type Stage = FeatureNode['stage'];
interface Step { at: number; stages: Partial<Record<'A' | 'B' | 'C' | 'D' | 'E' | 'F', Stage | 'landed'>>; act: Partial<Record<string, number>>; pTab: boolean; qWip: boolean; tabs: Record<string, number> }

function nodes(w: World, s: Step): FeatureNode[] {
  const out: FeatureNode[] = [];
  // the last push / diff change of each feature persists across steps (a quiet step leaves the old time, it does not erase it)
  for (const [k, at] of Object.entries(s.act)) if (typeof at === 'number') w.last[k] = at;
  const ev = (k: string) => [{ source: 'push', atMs: w.last[k] ?? null }];
  // claimed cells P (HAND-01) and Q (HAND-02) — both name f.d (a prediction)
  out.push({ id: 'cell:P', stage: 'claimed', cell: 'P', seat: 'HAND-01', writer: 'HAND-01', files: [w.f.d], concepts: ['cell:P'], evidence: [{ source: 'tab', atMs: s.tabs['HAND-01'] ?? null }], ended: s.pTab ? null : 'tab-closed' });
  const q = s.qWip ? worktreeDiff(spawnGit, w.wt, 'main', T) : null;
  out.push({ id: 'cell:Q', stage: q && q.files.length ? 'wip' : 'claimed', cell: 'Q', seat: 'HAND-02', writer: 'HAND-02', files: q && q.files.length ? q.files : [w.f.d], concepts: ['cell:Q'],
    evidence: [{ source: 'tab', atMs: s.tabs['HAND-02'] ?? null }, ...(q ? [{ source: 'diff-change', atMs: w.last.Q ?? null }] : [])] });
  const files: Record<string, string[]> = { A: [w.f.a], B: [w.f.a], C: [w.f.c], D: [w.f.c], E: [w.f.b], F: [w.f.b] };
  const cellOf: Record<string, string> = { A: 'CA', B: 'CB', C: 'CC', D: 'CD', E: 'CE', F: 'CF' };
  for (const k of ['A', 'B', 'C', 'D', 'E', 'F'] as const) {
    const st = s.stages[k];
    if (!st || st === 'landed') continue;
    const queued = st === 'ready' || st === 'landing-queue';
    const concepts = k === 'E' || k === 'F' ? [`cell:${cellOf[k]}`, `decision:${w.decision}`] : [`cell:${cellOf[k]}`];
    out.push({ id: `pr:${w.n[k]}`, stage: st, pr: w.n[k], head: w.heads[k], cell: cellOf[k], writer: `HAND-1${'ABCDEF'.indexOf(k)}`, draft: false, files: files[k]!,
      ...(queued ? { symbols: headSymbols(spawnGit, w.repo, w.main, w.heads[k]!, T) ?? [] } : {}), concepts,
      doneWhen: k === 'E' ? `bar returns the new first term (${w.decision})` : k === 'F' ? `bar returns the new last term (${w.decision})` : null, evidence: ev(k) });
  }
  return out;
}

type ScenePorts = OverlapActPorts & { setClock(ms: number): void };
function ports(w: World): ScenePorts {
  const policy = loadIncidentPolicy().policy!;
  const io = { stateRoot: w.state, policy, domain: OVERLAP_DOMAIN, notify: (n: IncidentNotice) => { w.mails.push(n); } };
  let clock = T0;
  return {
    cases: () => readCases(w.state, OVERLAP_DOMAIN).map(c => ({ id: c.id, open: c.state !== 'resolved' })),
    raise: (i) => raise(io, { ...i, by: 'TRAIN-MANAGER' }, new Date(clock)).outcome,
    openCase: (id, subject, slaMin) => !!openCase(w.state, { domain: OVERLAP_DOMAIN, id, subject, owner: 'TRAIN-MANAGER', slaMin, by: 'TRAIN-MANAGER', why: subject }, new Date(clock)),
    resolveCase: (id, why) => !!moveCase(w.state, OVERLAP_DOMAIN, id, 'resolved', { by: 'TRAIN-MANAGER', why }, new Date(clock)),
    runtimePins: () => readRuntimePins(w.state, clock),
    putPin: (pin) => { putRuntimePin(w.state, { file: pin.file, prs: [...pin.prs], by: 'TRAIN-MANAGER', at: new Date(clock).toISOString(), until: new Date(clock + PIN_TTL_MIN * MIN).toISOString() }, clock); },
    releaseCell: (cell, owner) => { w.releases.push(`${cell}<-${owner}`); return { ok: true }; },
    // the scene clock (both engines advance it per step)
    setClock: (ms: number) => { clock = ms; },
  };
}

async function runStep(engine: string, w: World, p: ScenePorts, s: Step, tm: TmHarness | null): Promise<OverlapMap> {
  p.setClock(s.at);
  const conflicts = (a: FeatureNode, b: FeatureNode) => (a.head && b.head ? mergeTreeConflicts(spawnGit, w.repo, a.head, b.head, T) : null);
  const map = buildOverlapMap(nodes(w, s), POLICY, LIVENESS, s.at, conflicts);
  if (engine === 'graph' && tm) { tm.current = map; await tm.tick(new Date(s.at)); return map; }
  for (const item of overlapPlan(map, p)) runOverlapItem(item, map, p, POLICY);
  return map;
}

// ── the graph engine: the REAL train-manager loop agent tick over the same map ─────────────────────────────────────────
interface TmHarness { current: OverlapMap | null; tick(now: Date): Promise<void> }
async function trainManager(w: World, p: OverlapActPorts, root: string): Promise<TmHarness> {
  const { loadCard } = await import('../../../loop-agent/card.js');
  const { fileAgentMemory } = await import('../../../loop-agent/memory.js');
  const { tickAgent } = await import('../../../loop-agent/runtime.js');
  const { createBody } = await import('../../../loop-agent/bodies/train-manager.js');
  const card = loadCard('train-manager');
  const h: TmHarness = { current: null, async tick() { /* replaced below */ } };
  const body = createBody({ stateRoot: w.state, card }, {
    readLedger: () => [], listPrs: async () => [], policy: () => null, post: () => null,
    runtimePins: (nowMs) => readRuntimePins(w.state, nowMs),
    putPin: (pin, nowMs) => { putRuntimePin(w.state, pin, nowMs); },
    releasePin: () => false,
    overlap: () => (h.current ? { map: h.current, policy: POLICY, ports: p, unmeasured: [] } : null),
  });
  const memory = fileAgentMemory(join(root, 'tm'), card.id, card.supervisor);
  h.tick = async (now) => { await tickAgent(card, body, { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null }, now); };
  return h;
}

// ── the scene ────────────────────────────────────────────────────────────────────────────────────────────────────────
const edge = (m: OverlapMap, x: string, y: string) => m.edges.find(e => (e.a === x && e.b === y) || (e.a === y && e.b === x));

async function scene(ctx: SimWorldScenarioContext, seed: number): Promise<Record<string, unknown> | SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), `sim-overlap-${ctx.engine}-${seed}-`));
  try {
    const w = makeWorld(seed, root);
    const p = ports(w);
    const tm = ctx.engine === 'graph' ? await trainManager(w, p, root) : null;
    const id = (k: keyof World['n']) => `pr:${w.n[k]}`;
    const tabs = (at: number) => ({ 'HAND-01': at, 'HAND-02': at });
    const weights: number[] = [];
    const where = `seed ${seed} ${ctx.engine}`;

    // S1 — everything opens: A,B pr-opened · C,D pr-opened · E,F ready · P,Q claimed (both predict f.d)
    let at = T0;
    let m = await runStep(ctx.engine, w, p, { at, stages: { A: 'pr-opened', B: 'pr-opened', C: 'pr-opened', D: 'pr-opened', E: 'ready', F: 'ready' }, act: { A: at, B: at, C: at, D: at, E: at, F: at }, pTab: true, qWip: false, tabs: tabs(at) }, tm);
    weights.push(edge(m, id('A'), id('B'))?.weight ?? 0);
    const pq = edge(m, 'cell:P', 'cell:Q');
    if (pq?.level !== 'weak') return fail('O2-predicted-weak', `${where}: P×Q ${JSON.stringify(pq)}`);
    const ef = edge(m, id('E'), id('F'));
    if (!ef?.clash || ef.next !== 'clash-card' || ef.conflict?.length) return fail('O6-clash-edge', `${where}: E×F ${JSON.stringify(ef)}`);

    // S2 — A ready (B still pr-opened) · Q's hand writes a real file on another path (f.e) in its worktree
    at += 10 * MIN;
    writeFileSync(join(w.wt, w.f.e), 'export const e = 1;\n');
    m = await runStep(ctx.engine, w, p, { at, stages: { A: 'ready', B: 'pr-opened', C: 'pr-opened', D: 'pr-opened', E: 'ready', F: 'ready' }, act: { A: at, B: at, C: at, D: at, E: at, F: at, Q: at }, pTab: true, qWip: true, tabs: tabs(at) }, tm);
    weights.push(edge(m, id('A'), id('B'))?.weight ?? 0);
    if (edge(m, 'cell:P', 'cell:Q')) return fail('O2-predicted-gone', `${where}: P×Q still on the map after Q's real diff ${m.nodes.find(n => n.id === 'cell:Q')?.files.join(',')}`);
    if (m.nodes.find(n => n.id === 'cell:Q')?.stage !== 'wip') return fail('O2-wip', `${where}: Q not wip`);

    // S3 — both ready → real merge-tree conflict → strong → serialize
    at += 10 * MIN;
    m = await runStep(ctx.engine, w, p, { at, stages: { A: 'ready', B: 'ready', C: 'pr-opened', D: 'pr-opened', E: 'ready', F: 'ready' }, act: { A: at, B: at, C: at, D: at, E: at, F: at, Q: at }, pTab: true, qWip: true, tabs: tabs(at) }, tm);
    const ab = edge(m, id('A'), id('B'));
    weights.push(ab?.weight ?? 0);
    if (ab?.level !== 'strong' || ab.kind !== 'conflict' || !ab.conflict?.includes(w.f.a)) return fail('O3-strong', `${where}: A×B ${JSON.stringify(ab)}`);
    const pins = readRuntimePins(w.state, at);
    if (pins.length !== 1 || pins[0]!.file !== w.f.a || pins[0]!.prs.join(',') !== `${w.n.A},${w.n.B}`) return fail('O3-one-pin-in-order', `${where}: ${JSON.stringify(pins)}`);

    // S4 — both in the landing queue (still conflicting) → heavier · no second pin
    at += 10 * MIN;
    m = await runStep(ctx.engine, w, p, { at, stages: { A: 'landing-queue', B: 'landing-queue', C: 'pr-opened', D: 'pr-opened', E: 'ready', F: 'ready' }, act: { A: at, B: at, C: at, D: at, E: at, F: at, Q: at }, pTab: true, qWip: true, tabs: tabs(at) }, tm);
    weights.push(edge(m, id('A'), id('B'))?.weight ?? 0);
    if (!(weights[0]! < weights[1]! && weights[1]! < weights[2]! && weights[2]! < weights[3]!)) return fail('O1-weight-rises', `${where}: ${weights.map(x => x.toFixed(3)).join(' → ')}`);
    if (readRuntimePins(w.state, at).length !== 1) return fail('O3-no-second-pin', where);

    // S5 — A lands first (a real merge on main) → the pair leaves the map → strong case settles · B now conflicts with main
    at += 10 * MIN;
    git(w.repo, 'checkout', '-q', 'main'); git(w.repo, 'merge', '-q', '--ff-only', w.heads.A!);
    w.main = git(w.repo, 'rev-parse', 'HEAD');
    m = await runStep(ctx.engine, w, p, { at, stages: { A: 'landed', B: 'landing-queue', C: 'pr-opened', D: 'pr-opened', E: 'ready', F: 'ready' }, act: { B: at, C: at, D: at, E: at, F: at, Q: at }, pTab: true, qWip: true, tabs: tabs(at) }, tm);
    const bMain = mergeTreeConflicts(spawnGit, w.repo, w.main, w.heads.B!, T);
    if (!bMain?.includes(w.f.a)) return fail('O4-b-vs-main', `${where}: ${JSON.stringify(bMain)}`);
    const strongOpen = readCases(w.state, OVERLAP_DOMAIN).filter(c => c.id.startsWith('strong:') && c.state !== 'resolved');
    if (strongOpen.length) return fail('O4-strong-settles', `${where}: ${strongOpen.map(c => c.id).join(',')}`);

    // O5 — C×D is a medium edge on the map, recorded only: no mail names it or A×B (S1…S5 all saw the pairs)
    const cd = edge(m, id('C'), id('D'));
    if (cd?.level !== 'medium' || cd.next !== 'record-only') return fail('O5-medium-record-only', `${where}: ${JSON.stringify(cd)}`);
    if (w.mails.some(n => n.body.includes(`#${w.n.C}`) || n.body.includes(`#${w.n.A}`))) return fail('O5-no-overlap-mail', `${where}: ${w.mails.map(n => n.body.slice(0, 80)).join(' | ')}`);
    // O6 — one clash card for E×F
    const clashes = readCases(w.state, OVERLAP_DOMAIN).filter(c => c.id.startsWith('clash:'));
    if (clashes.length !== 1) return fail('O6-one-clash', `${where}: ${clashes.map(c => c.id).join(',')}`);

    // S6 — P's tab closes → P leaves at once · C, D and Q stop (no push · no diff change) for 20 h → decay → abandon
    at += 20 * 60 * MIN;
    const quiet = { B: at, E: at, F: at };
    m = await runStep(ctx.engine, w, p, { at, stages: { B: 'landing-queue', C: 'pr-opened', D: 'pr-opened', E: 'ready', F: 'ready' }, act: quiet, pTab: false, qWip: true, tabs: { 'HAND-02': T0 + 40 * MIN } }, tm);
    if (m.nodes.some(n => n.id === 'cell:P') || !m.ended.some(e => e.id === 'cell:P' && e.basis === 'tab-closed')) return fail('O7-tab-closed', `${where}: ${JSON.stringify(m.ended)}`);
    const sus = m.suspects.map(s => s.node.id).sort();
    if (sus.join(',') !== ['cell:Q', id('C'), id('D')].sort().join(',')) return fail('O7-decay-suspects', `${where}: ${sus.join(',')}`);
    if (edge(m, id('C'), id('D'))) return fail('O7-suspect-edge-dropped', where);
    const abandon = readCases(w.state, OVERLAP_DOMAIN).filter(c => c.id.startsWith('abandon:') && c.state !== 'resolved').map(c => c.id).sort();
    if (abandon.join(',') !== [`abandon:cell:Q`, `abandon:${id('C')}`, `abandon:${id('D')}`].sort().join(',')) return fail('O7-abandon-cases', `${where}: ${abandon.join(',')}`);
    if (w.releases.join(',') !== 'Q<-HAND-02') return fail('O7-cell-door', `${where}: ${w.releases.join(',')}`);
    if (w.mails.some(n => n.body.includes(`#${w.n.C}`) && n.body.includes('이탈 처리'))) return fail('O7-pr-triage-no-mail', where);

    // S7 — C pushes again → weight back → its abandon case settles (D stays abandoned)
    at += 5 * MIN;
    m = await runStep(ctx.engine, w, p, { at, stages: { B: 'landing-queue', C: 'pr-opened', D: 'pr-opened', E: 'ready', F: 'ready' }, act: { ...quiet, B: at, E: at, F: at, C: at }, pTab: false, qWip: true, tabs: { 'HAND-02': T0 + 40 * MIN } }, tm);
    const c = m.nodes.find(n => n.id === id('C'));
    if (!c || c.live.state !== 'live') return fail('O7-recovers', `${where}: ${JSON.stringify(c?.live)}`);
    const cCase = readCases(w.state, OVERLAP_DOMAIN).find(x => x.id === `abandon:${id('C')}`);
    if (cCase?.state !== 'resolved') return fail('O7-abandon-settles', `${where}: ${cCase?.state}`);
    if (w.mails.some(n => n.body.includes('겹침 알림'))) return fail('O5-no-notice-ever', where);

    // O8 — git debris (plan only): an expired worktree · a closed branch with no own commits · a special ref with own commits
    const wtSweep = sweepPins([{ path: w.wt, branch: `hand-q/Q-${seed}`, owner: 'HAND-02', ownerTabAtMs: T0 + 40 * MIN, lastCommitMs: null, lastChangeMs: T0 + 40 * MIN, openPrUpdatedMs: null, dirty: true, unpushed: 0, released: false }],
      worktreeSpec, LIVENESS, at + 3 * 24 * 60 * MIN, planWorktree);
    const plan = wtSweep.disposed[0]?.result as { action?: string; archiveFirst?: boolean } | undefined;
    if (plan?.action !== 'return-ritual' || plan.archiveFirst !== true) return fail('O8-worktree-plan', `${where}: ${JSON.stringify(wtSweep.disposed)}`);
    const refs = sweepPins([
      { ref: `pr-${w.n.D}`, kind: 'branch' as const, openPrUpdatedMs: null, ownCommits: 0, lastCommitMs: null, landed: false, prClosed: true },
      { ref: `train-manager/pr/${w.n.B}`, kind: 'ref' as const, openPrUpdatedMs: null, ownCommits: 1, lastCommitMs: T0, landed: false, prClosed: false },
    ], refSpec, LIVENESS, at + 3 * 24 * 60 * MIN, planRef);
    const del = refs.ended.map(e => planRef(e.item, e.verdict).action);
    const arch = refs.disposed.map(d => (d.result as { action: string }).action);
    if (del.join(',') !== 'delete' || arch.join(',') !== 'archive-ref') return fail('O8-ref-plans', `${where}: ${del.join(',')} / ${arch.join(',')}`);
    if (git(w.repo, 'worktree', 'list', '--porcelain').split('\n').filter(l => l.startsWith('worktree ')).length !== 2) return fail('O8-nothing-removed', where);

    return { seed, weights: weights.map(x => Number(x.toFixed(3))), mails: w.mails.length, clash: clashes.length, pin: `${w.n.A}→${w.n.B}`,
      abandoned: abandon.length, released: w.releases.length };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  if (!loadIncidentPolicy().policy) return fail('incident-policy-unreadable', 'src/kit/incident/policy.yaml');
  const out: Array<Record<string, unknown>> = [];
  for (let k = 0; k < 5; k++) {
    const r = await scene(ctx, (ctx.seed + k) >>> 0);
    if ('ok' in r && r.ok === false) return r as SimWorldScenarioOutcome;
    out.push(r);
  }
  ctx.recorder.event('feature-overlap', { engine: ctx.engine, rows: out });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUP-FEATURE-OVERLAP',
  title: 'feature overlap map ⊕ pin liveness on a real git repo — weight rises with stage · a predicted-only overlap fades · a real merge-tree conflict between two queued heads → one runtime pin in landing order · A lands → the strong case settles · medium pairs recorded only (no mail) · one clash card · tab closed → gone at once · quiet → decay → abandon (cell door · PR triage case) · push → weight back · expired worktree / ref → plans only',
  run,
}];
