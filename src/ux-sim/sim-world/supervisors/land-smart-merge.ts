// SIM-WORLD supervisors · LAND-SMART-MERGE-REGISTRY (LAND-SMART-MERGE-NOT-REFUSE · 대표 12-01 05:4x «거절까지 하면서 해야 할까요» ·
// 06:0x «DSP·런닥터·리뷰 셋 사이에 맥락이 공유되면 미리 대응하고 스마트머지가 쉬워진다»).
// 대표 spec: «손 3명이 같은 등록부 파일 + 1명이 같은 키 다른 값을 동시에 → 기대: 배정 때 3건 예측 기록 · 런닥터가 겹침 사건 2건 · 리뷰가
// auto 2 / semantic 1 표시 · 착지 3 자동 병합 + 1 재작업 사건 · 착지 거절 0».
//
// A REAL git world per seed (a bare `origin` · a hands clone · a land clone · a finisher clone · a review clone in a temp dir) with
// the two real registry files of this repo (src/ux-sim/worlds/expect/supervisors.json one-entry-per-line · the
// sim-world-supervisors.yaml flow-map list — the policy.yaml `registry_files` paths), seeded with 3–7 pre-existing entries.
// Four hands branch from the same main at the same time:
//   H1 #101 · H2 #102 · H3 #103 add one NEW distinct key each to both registries (H3's cell names no path → unpredicted)
//   H4 #104 adds H2's key with a DIFFERENT value (the same key, another feature) → the semantic one
// Expected (literals · rule 11 — counted from how the world is built, never from the kit's verdicts):
//   predict 3 (H1 · H2 · H4 · DSP at claim) · run-doctor overlap notices 2 (H2 → #101 · H4 → #101 · the lead H1 is never told ·
//   H3 has no record) · review forecasts auto 2 (#101 · #102) / semantic 1 (#104 vs #102) · land: #101 clean · #102 · #103 · #104
//   each refused once for merge-conflict and handed to the smart-merge refresh in the same tick (autoMerge) → auto-merged 3
//   (#102 · #103 · #104 after rework) ⊕ semantic-conflict 1 (#104 · the author's rework case with the key) → H4 renames its key
//   (new head) → auto-merged → landed · landed 4 · refused without autoMerge 0 · churn signal (isChurnRow) 1 · the record's hit
//   rate: files 6/6 · forecast 3/3 · final main = every key once, every pre-existing line byte-identical.
// Two engines: legacy = the kit functions in order (dspPredict → matchRecordCell/actualRow → doctorAlerts/alertRow →
// reviewForecast ⊕ pairVerdict on the real blobs → land merge · real smart-merge refreshSync → landRow / hitRate) · graph = the
// REAL land graph tickLand (live mode · hotFiles · finisher refresh = the real kit/smart-merge refreshSync pushing into origin) ⊕
// the REAL run-doctor loop agent tick (tickAgent · `hot` deps · overlap-notice) ⊕ liveReviewForecast (fetch pull/<N>/head).
// Seats are scene names (HAND-0n), no real seats.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { actualRow, alertRow, appendHotRow, doctorAlerts, dspPredict, hitRate, landRow, matchRecordCell, readHotRows, reviewForecast, type HotRow } from '../../../kit/feature-overlap/hot-record.js';
import { liveReviewForecast, pairVerdict } from '../../../kit/feature-overlap/hot-record-live.js';
import { predictedPaths } from '../../../kit/feature-overlap/live.js';
import { refreshSync, type SmartMergeResult } from '../../../kit/smart-merge/api.js';
import type { RefreshResult } from '../../../land-graph/finisher.js';
import { isChurnRow, tickLand, type LandDeps, type LedgerRow, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const MIN = 60_000;
const T0 = Date.parse('2026-12-01T00:00:00.000Z');
const MAX_TICKS = 12; // not-policy: the scene's bound on land ticks (the world needs 9)
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// The registry paths (policy.yaml `registry_files` — the YAML merges by key only when listed there).
const J = 'src/ux-sim/worlds/expect/supervisors.json';
const Y = 'src/ux-sim/worlds/sim-world-supervisors.yaml';

// ── git ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
const ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
function gitTry(cwd: string, ...args: string[]) {
  const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', timeout: 30_000, env: ENV });
  return { status: r.status ?? -1, out: (r.stdout ?? '').trim(), err: (r.stderr ?? '').trim() };
}
function git(cwd: string, ...args: string[]): string {
  const r = gitTry(cwd, ...args);
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} (${cwd}): ${r.err.slice(0, 200)}`);
  return r.out;
}
function clone(root: string, name: string): string {
  const dir = join(root, name);
  git(root, 'clone', '-q', join(root, 'origin.git'), dir);
  git(dir, 'config', 'user.email', 'sim@example.invalid'); git(dir, 'config', 'user.name', 'sim');
  return dir;
}

// ── the registries (the one-entry-per-line JSON and the flow-map YAML list) ─────────────────────────────────────────────
type Entry = readonly [key: string, value: string];
const jsonText = (es: readonly Entry[]) => `{\n  "schema": 1,\n  "entries": {\n${es.map(([k, v]) => `    "supervisors/${k}": {"expect": "green", "greenSince": "sim", "reason": "${v}"}`).join(',\n')}\n  }\n}\n`;
const yamlText = (es: readonly Entry[]) => `# SIM-WORLD supervisors pack (scene copy)\nschema: 1\nworld: supervisors\nscenarios:\n${es.map(([k, v]) => `  - { id: ${k}, module: ${v} }`).join('\n')}\n`;

interface Hand { readonly name: 'H1' | 'H2' | 'H3' | 'H4'; readonly seat: string; readonly cell: string; readonly pr: number; readonly key: string; readonly value: string; readonly module: string; readonly text: string; readonly branch: string; head: string }
interface World {
  readonly seed: number; readonly root: string; readonly state: string; readonly locks: string;
  readonly hands: string; readonly land: string; readonly fin: string; readonly review: string;
  readonly pre: Entry[]; readonly base: string; readonly h: Record<Hand['name'], Hand>;
  readonly prs: Map<number, PrInfo>; readonly receipts: Map<string, { reusedFrom?: string }>;
  readonly posts: Array<{ to: string; body: string }>; readonly trace: string[];
}

function makeWorld(seed: number, root: string): World {
  const r = rng(seed);
  const pool = ['LAND-STALL', 'JB-SIGN', 'RAIL-RC', 'ORG-LAYOUT', 'ASSIGN-100', 'LIAISON-HOST', 'KPI-LINT', 'REVIEW-QUEUE', 'WAIT-REROUTE', 'SAME-SITUATION'];
  const nPre = 3 + Math.floor(r() * 5);
  const names = [...pool].sort(() => r() - 0.5).slice(0, nPre).map(n => `${n}-S${seed}`);
  const pre: Entry[] = names.map(n => [n, `pre-existing ${n.toLowerCase()}`]);
  const preY: Entry[] = names.map(n => [n, `src/ux-sim/sim-world/supervisors/${n.toLowerCase()}.ts`]);
  const word = ['ALPHA', 'BRAVO', 'CHARLIE', 'DELTA', 'ECHO', 'FOXTROT'];
  const off = Math.floor(r() * 3);
  const K = (i: number) => `HOT-${word[(i + off) % word.length]}-S${seed}`;
  const mk = (name: Hand['name'], i: number, key: string, value: string, named: boolean): Hand => {
    const cell = `HOTREG-${seed}-${name}`;
    const module = `src/ux-sim/sim-world/supervisors/hot-${name.toLowerCase()}-s${seed}.ts`;
    const text = named ? `${cell} · scenario ${key} — register it in ${J} and ${Y}` : `${cell} · scenario ${key} — wire it into the supervisors pack the usual way`;
    return { name, seat: `HAND-0${i}`, cell, pr: 100 + i, key, value, module, text, branch: `hand/${cell}`, head: '' };
  };
  const h = {
    H1: mk('H1', 1, K(0), 'H1 feature', true),
    H2: mk('H2', 2, K(1), 'H2 feature', true),
    H3: mk('H3', 3, K(2), 'H3 feature', false),          // unpredicted: the cell names no path
    H4: mk('H4', 4, K(1), 'H4 other feature', true),     // H2's key with another value
  };
  // origin ⊕ main
  const state = join(root, 'state'); const locks = join(root, 'locks');
  mkdirSync(state, { recursive: true }); mkdirSync(locks, { recursive: true });
  git(root, 'init', '-q', '--bare', '-b', 'main', join(root, 'origin.git'));
  const seedRepo = join(root, 'seed'); mkdirSync(seedRepo);
  git(seedRepo, 'init', '-q', '-b', 'main'); git(seedRepo, 'config', 'user.email', 'sim@example.invalid'); git(seedRepo, 'config', 'user.name', 'sim');
  write(seedRepo, J, jsonText(pre)); write(seedRepo, Y, yamlText(preY));
  git(seedRepo, 'add', '-A'); git(seedRepo, 'commit', '-q', '-m', 'main');
  git(seedRepo, 'remote', 'add', 'origin', join(root, 'origin.git')); git(seedRepo, 'push', '-q', 'origin', 'main');
  const base = git(seedRepo, 'rev-parse', 'HEAD');
  const w: World = { seed, root, state, locks, hands: clone(root, 'hands'), land: clone(root, 'land'), fin: clone(root, 'fin'), review: clone(root, 'review'),
    pre, base, h, prs: new Map(), receipts: new Map(), posts: [], trace: [] };
  // every hand branches from the same main and adds its one entry at the end of both registries (the 11-30 night shape)
  for (const x of Object.values(h)) {
    git(w.hands, 'checkout', '-q', '--detach', base);
    write(w.hands, J, jsonText([...pre, [x.key, x.value]]));
    write(w.hands, Y, yamlText([...preY, [x.key, x.module]]));
    write(w.hands, x.module, `export const scenario = '${x.key}';\n`);
    git(w.hands, 'add', '-A'); git(w.hands, 'commit', '-q', '-m', `${x.cell}: add ${x.key}`);
    x.head = git(w.hands, 'rev-parse', 'HEAD');
    git(w.hands, 'push', '-q', 'origin', `${x.head}:refs/heads/${x.branch}`, `${x.head}:refs/pull/${x.pr}/head`);
    w.prs.set(x.pr, { number: x.pr, head: x.head, base: 'main', draft: true, state: 'OPEN', title: `${x.cell}: register ${x.key}`, author: x.seat, files: [J, Y, x.module].sort(), headRef: x.branch });
    w.receipts.set(x.head, {}); // each hand ran its own pregate on its head
  }
  return w;
}
function write(repo: string, path: string, body: string): void { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), body); }

/** H4's rework after the semantic-conflict case: the same entry under its own key (a rename) · a new head on its branch. */
function rework(w: World): void {
  const x = w.h.H4; const key = `HOT-H4OWN-S${w.seed}`;
  git(w.hands, 'checkout', '-q', '--detach', x.head);
  const preY: Entry[] = w.pre.map(([n]) => [n, `src/ux-sim/sim-world/supervisors/${n.toLowerCase()}.ts`]);
  write(w.hands, J, jsonText([...w.pre, [key, x.value]]));
  write(w.hands, Y, yamlText([...preY, [key, x.module]]));
  git(w.hands, 'add', '-A'); git(w.hands, 'commit', '-q', '-m', `${x.cell}: own key ${key} (rework after the semantic conflict with #${w.h.H2.pr})`);
  x.head = git(w.hands, 'rev-parse', 'HEAD');
  git(w.hands, 'push', '-q', 'origin', `${x.head}:refs/heads/${x.branch}`, `+${x.head}:refs/pull/${x.pr}/head`);
  w.prs.set(x.pr, { ...w.prs.get(x.pr)!, head: x.head });
  w.trace.push(`rework #${x.pr}`);
}

// ── shared world ports (both engines run the same git) ─────────────────────────────────────────────────────────────────
/** The land command stand-in: a real `merge --no-ff` of the PR head onto origin main · conflict → rc 3 «STOP merge-conflict». */
function landMerge(w: World, p: PrInfo): { rc: number; text: string } {
  git(w.land, 'fetch', '-q', 'origin', 'main', `+refs/heads/${p.headRef}:refs/remotes/origin/${p.headRef}`);
  git(w.land, 'checkout', '-q', '--detach', 'origin/main');
  const m = gitTry(w.land, 'merge', '--no-ff', '--no-edit', '-m', `land #${p.number}`, p.head);
  // c364b77898: rc=3 is a fetch failure; op-direct-land-v2 uses rc=7 for merge conflicts.
  if (m.status !== 0) { gitTry(w.land, 'merge', '--abort'); return { rc: 7, text: `STOP merge-conflict: #${p.number} does not merge onto main` }; }
  git(w.land, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  w.prs.set(p.number, { ...w.prs.get(p.number)!, state: 'MERGED' });
  return { rc: 0, text: `OK merged #${p.number}` };
}
/** The finisher's refresh = the REAL kit/smart-merge refreshSync (rerere → registry-structural → card) pushing into origin. */
function refreshPr(w: World, p: PrInfo): { result: RefreshResult; newHead?: string; why?: string; raw: SmartMergeResult } {
  const r = refreshSync({ repo: w.fin, pr: p.number, head: p.head, branch: p.headRef!, lockDir: w.locks, handBusyCheck: () => null, caller: 'sim-land-smart-merge' });
  if (r.result === 'merged' || r.result === 'rebuilt') {
    w.prs.set(p.number, { ...w.prs.get(p.number)!, head: r.newHead });
    // «focused light re-verify» stand-in: the merged head carries the PR's own diff unchanged (receipt reused · own-diff)
    w.receipts.set(r.newHead, { reusedFrom: p.head });
    return { result: r.result, newHead: r.newHead, raw: r };
  }
  if (r.result === 'conflict' || r.result === 'guard') return { result: r.result, why: r.card.slice(0, 1500), raw: r };
  if (r.result === 'needs-llm') return { result: 'needs-llm', why: r.files.join(', '), raw: r };
  if (r.result === 'up-to-date') return { result: 'up-to-date', raw: r };
  return { result: r.result, why: 'why' in r ? r.why : r.result, raw: r };
}
const handOfCell = (w: World, cell: string) => Object.values(w.h).find(x => x.cell === cell)!;
const handOfPr = (w: World, pr: number) => Object.values(w.h).find(x => x.pr === pr)!;
const HOT = { hot: [J, Y], registries: [J, Y] } as const;

/** DSP at claim (both engines — the assignment door): one predict row per cell that names a hot path. */
function claim(w: World, now: Date): void {
  for (const x of Object.values(w.h)) {
    const p = dspPredict(readHotRows(w.state), { cell: x.cell, seat: x.seat, cellPaths: predictedPaths(x.text), hot: HOT.hot, registries: HOT.registries }, now);
    if (p) { appendHotRow(w.state, p.row); w.trace.push(`predict ${x.name}`); }
  }
}
const alertTrace = (w: World) => { for (const r of readHotRows(w.state).filter(r => r.kind === 'alert')) w.trace.push(`alert ${handOfCell(w, r.cell).name}→#${r.lead}`); };
const reviewTrace = (w: World) => { for (const r of readHotRows(w.state).filter(r => r.kind === 'review')) w.trace.push(`review #${r.pr} ${r.forecast}`); };

// ── legacy engine: the kit functions in order ─────────────────────────────────────────────────────────────────────────
async function legacy(w: World): Promise<LedgerRow[]> {
  const now = new Date(T0 + MIN);
  for (const p of w.prs.values()) {
    const rows = readHotRows(w.state); const c = matchRecordCell(rows, p);
    const a = c ? actualRow(rows, c, p.number, p.files, HOT.hot, HOT.registries, now) : null;
    if (a) appendHotRow(w.state, a);
  }
  for (const a of doctorAlerts(readHotRows(w.state))) { if (a.seat) w.posts.push({ to: a.seat, body: a.line }); appendHotRow(w.state, alertRow(a, now)); }
  alertTrace(w);
  const blob = (ref: string, path: string) => gitTry(w.hands, 'show', `${ref}:${path}`).out + '\n';
  for (const x of Object.values(w.h)) {
    const r = reviewForecast(readHotRows(w.state), x.pr, (path, other) => {
      const oh = w.prs.get(other)!.head; const mb = git(w.hands, 'merge-base', x.head, oh);
      return pairVerdict(path, blob(mb, path), blob(x.head, path), blob(oh, path));
    }, now);
    if (r) appendHotRow(w.state, r.row);
  }
  reviewTrace(w);
  // land in PR order · a conflict → the smart-merge refresh → land the merged head · a semantic conflict → the author reworks
  const ledger: LedgerRow[] = [];
  const at = (k: number) => new Date(T0 + (10 + k) * MIN);
  const row = (k: number, r: Omit<LedgerRow, 'at' | 'mode'>) => { ledger.push({ at: at(k).toISOString(), mode: 'live', ...r }); };
  const queue = [...w.prs.keys()].sort((a, b) => a - b);
  for (let k = 0; queue.length && k < MAX_TICKS; k++) {
    const n = queue.shift()!; let p = w.prs.get(n)!;
    const landed = () => { row(k, { pr: n, head: p.head, event: 'landed' }); w.trace.push(`landed #${n}`); const lr = landRow(readHotRows(w.state), n, 'landed', at(k)); if (lr) appendHotRow(w.state, lr); };
    if (landMerge(w, p).rc === 0) { landed(); continue; }
    row(k, { pr: n, head: p.head, event: 'refused', cls: 'merge-conflict', autoMerge: true });
    const r = refreshPr(w, p);
    const result = r.result === 'merged' || r.result === 'rebuilt' ? 'auto-merged' as const : 'semantic-conflict' as const;
    row(k, { pr: n, head: p.head, event: 'smart-merge', result, why: (r.why ?? '').slice(0, 600) });
    w.trace.push(`smart-merge #${n} ${result}`);
    const lr = landRow(readHotRows(w.state), n, result, at(k)); if (lr) appendHotRow(w.state, lr);
    if (result === 'semantic-conflict') {
      w.posts.push({ to: p.author, body: `needs-finisher #${n}: ${r.why ?? ''}` });
      if (n === w.h.H4.pr) rework(w);
      queue.push(n); continue;
    }
    p = w.prs.get(n)!;
    if (landMerge(w, p).rc !== 0) { row(k, { pr: n, head: p.head, event: 'refused', cls: 'merge-conflict' }); queue.push(n); continue; }
    landed();
  }
  return ledger;
}

// ── graph engine: the REAL land graph tick ⊕ the REAL run-doctor loop agent ⊕ liveReviewForecast ─────────────────────────
async function graph(w: World): Promise<LedgerRow[]> {
  let clock = T0 + MIN;
  const receipt = (n: number, head: string): Receipt | null => {
    const r = w.receipts.get(head);
    return r ? { dir: `/sim/receipts/PREGATE-GREEN/${n}-${head.slice(0, 12)}`, head, host: 'sim-host', focused: ['src/sim/registry.test.ts'], rawDir: '/sim/raw', ...(r.reusedFrom ? { reusedFrom: r.reusedFrom, reusedVia: 'own-diff' as const } : {}) } : null;
  };
  const d: LandDeps = {
    now: () => new Date(clock), stateRoot: w.state, mode: 'live', slots: 2,
    listPrs: async () => [...w.prs.values()].filter(p => p.state === 'OPEN').map(p => ({ ...p })),
    prNow: async n => { const p = w.prs.get(n); return p ? { ...p } : null; },
    receipt, olderReceiptHead: () => null, focused: () => ({ pass: 3, fail: 0 }), security: () => [],
    land: async p => landMerge(w, p), record: () => {},
    post: (to, body) => { w.posts.push({ to, body }); },
    smartMerge: { mergedHeads: () => [], mergedBaseHead: () => null },
    finisher: {
      launchPregate: p => { w.receipts.set(p.head, {}); return { ok: true }; }, // the light pregate passes on the new head
      alive: () => false,
      refresh: p => { const r = refreshPr(w, p); return { result: r.result, ...(r.newHead ? { newHead: r.newHead } : {}), ...(r.why ? { why: r.why } : {}) }; },
    },
    hotFiles: () => HOT,
  };
  // implementing: the PRs are drafts — the tick writes the record's `actual` rows (real files) and lands nothing
  await tickLand(d);
  // run-doctor (the REAL loop agent body) while the hands implement
  const { loadCard } = await import('../../../loop-agent/card.js');
  const { fileAgentMemory } = await import('../../../loop-agent/memory.js');
  const { tickAgent } = await import('../../../loop-agent/runtime.js');
  const { createBody } = await import('../../../loop-agent/bodies/run-doctor.js');
  const card = loadCard('run-doctor');
  const body = createBody({ stateRoot: w.state, card }, {
    redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => [], inflight: () => false,
    diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, line: '' }), recordRetry: () => {},
    hot: { rows: () => readHotRows(w.state), append: row => appendHotRow(w.state, row), post: (seat, b) => { w.posts.push({ to: seat, body: b }); return w.posts.length; } },
  });
  const ports = { memory: fileAgentMemory(join(w.root, 'rd'), card.id, card.supervisor), post: () => null, beat: () => {}, speak: () => {}, llm: null };
  clock += MIN; await tickAgent(card, body, ports, new Date(clock));
  clock += MIN; await tickAgent(card, body, ports, new Date(clock)); // a second wake notices nothing new (once per cell)
  alertTrace(w);
  // review (REVIEW-LOOP): the live forecast — fetch pull/<N>/head of the earlier PRs · the registry 3-way merge of the heads
  clock += MIN;
  for (const x of Object.values(w.h)) liveReviewForecast(w.state, w.review, x.pr, x.head, new Date(clock));
  reviewTrace(w);
  // ready: the land graph ticks until every PR landed (the hand reworks once its semantic-conflict case arrives)
  for (const p of w.prs.values()) w.prs.set(p.number, { ...p, draft: false });
  let seen = 0;
  for (let k = 0; k < MAX_TICKS && [...w.prs.values()].some(p => p.state === 'OPEN'); k++) {
    clock += 5 * MIN;
    await tickLand(d);
    const rows = readLedger(w.state);
    for (const r of rows.slice(seen)) {
      if (r.event === 'smart-merge') w.trace.push(`smart-merge #${r.pr} ${r.result}`);
      if (r.event === 'landed') w.trace.push(`landed #${r.pr}`);
      if (r.event === 'smart-merge' && r.result === 'semantic-conflict' && r.pr === w.h.H4.pr) rework(w);
    }
    seen = rows.length;
  }
  return readLedger(w.state);
}
function readLedger(stateRoot: string): LedgerRow[] {
  try { return readFileSync(join(stateRoot, 'land-graph', 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as LedgerRow); } catch { return []; }
}

// ── the scene ────────────────────────────────────────────────────────────────────────────────────────────────────────
async function scene(ctx: SimWorldScenarioContext, seed: number): Promise<Record<string, unknown> | SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), `sim-land-smart-merge-${ctx.engine}-${seed}-`));
  try {
    const w = makeWorld(seed, root);
    const where = `seed ${seed} ${ctx.engine}`;
    claim(w, new Date(T0));
    const ledger = ctx.engine === 'graph' ? await graph(w) : await legacy(w);
    const hot: HotRow[] = readHotRows(w.state);
    const { H1, H2, H3, H4 } = w.h;
    const n = {
      predictions: hot.filter(r => r.kind === 'predict').length,
      doctorAlerts: hot.filter(r => r.kind === 'alert').length,
      reviewAuto: hot.filter(r => r.kind === 'review' && r.forecast === 'auto').length,
      reviewSemantic: hot.filter(r => r.kind === 'review' && r.forecast === 'semantic').length,
      autoMerged: ledger.filter(r => r.event === 'smart-merge' && r.result === 'auto-merged').length,
      semanticConflicts: ledger.filter(r => r.event === 'smart-merge' && r.result === 'semantic-conflict').length,
      landed: ledger.filter(r => r.event === 'landed').length,
      refusedAuto: ledger.filter(r => r.event === 'refused' && r.autoMerge).length,
      refusedNotAuto: ledger.filter(r => r.event === 'refused' && !r.autoMerge).length,
      churnSignal: ledger.filter(r => isChurnRow(r, ledger)).length,
    };
    const want = { predictions: 3, doctorAlerts: 2, reviewAuto: 2, reviewSemantic: 1, autoMerged: 3, semanticConflicts: 1, landed: 4, refusedAuto: 4, refusedNotAuto: 0, churnSignal: 1 };
    if (JSON.stringify(n) !== JSON.stringify(want)) return fail('counts', `${where}: got ${JSON.stringify(n)} want ${JSON.stringify(want)}`);
    const trace = [
      `predict H1`, `predict H2`, `predict H4`, `alert H2→#${H1.pr}`, `alert H4→#${H1.pr}`,
      `review #${H1.pr} auto`, `review #${H2.pr} auto`, `review #${H4.pr} semantic`,
      `landed #${H1.pr}`, `smart-merge #${H2.pr} auto-merged`, `landed #${H2.pr}`, `smart-merge #${H3.pr} auto-merged`, `landed #${H3.pr}`,
      `smart-merge #${H4.pr} semantic-conflict`, `rework #${H4.pr}`, `smart-merge #${H4.pr} auto-merged`, `landed #${H4.pr}`,
    ];
    if (w.trace.join(' | ') !== trace.join(' | ')) return fail('trace', `${where}:\n got  ${w.trace.join(' | ')}\n want ${trace.join(' | ')}`);
    // the overlap notices went to the later hands only (H2 · H4) — the lead H1 and the unpredicted H3 got none
    const notices = w.posts.filter(p => p.body.includes('[런닥터 · 겹침]'));
    if (notices.map(p => p.to).sort().join(',') !== [H2.seat, H4.seat].join(',') || notices.some(p => !p.body.includes(`#${H1.pr}`))) return fail('notices', `${where}: ${JSON.stringify(notices)}`);
    // the rework case names the clashing key · it reaches H4 (the author)
    const rw = w.posts.filter(p => p.to === H4.seat && p.body.includes('semantic conflict') && p.body.includes(H2.key));
    if (rw.length !== 1) return fail('rework-case', `${where}: ${w.posts.filter(p => p.to === H4.seat).map(p => p.body.slice(0, 160)).join(' || ')}`);
    // hit rate: 3 records × 2 hot files each = 6/6 · 3 forecasts judged (#101 · #102 landed clean/auto · #104 semantic) = 3/3
    const hr = hitRate(hot);
    if (hr.records !== 3 || !hr.line.includes('(6/6)') || !hr.line.includes('(3/3)')) return fail('hit-rate', `${where}: ${hr.line}`);
    // final main: every key once (H2's value kept · H4 under its own key) · every pre-existing line byte-identical
    git(w.land, 'fetch', '-q', 'origin', 'main');
    const mainJ = git(w.land, 'show', `origin/main:${J}`); const mainY = git(w.land, 'show', `origin/main:${Y}`);
    const entries = (JSON.parse(mainJ) as { entries: Record<string, { reason: string }> }).entries;
    const keys = Object.keys(entries).map(k => k.replace(/^supervisors\//u, '')).sort();
    const wantKeys = [...w.pre.map(([k]) => k), H1.key, H2.key, H3.key, `HOT-H4OWN-S${seed}`].sort();
    if (keys.join(',') !== wantKeys.join(',') || entries[`supervisors/${H2.key}`]?.reason !== 'H2 feature') return fail('final-main-json', `${where}: ${keys.join(',')}`);
    const baseJ = git(w.land, 'show', `${w.base}:${J}`).split('\n').map(l => l.replace(/,$/u, ''));
    const baseY = git(w.land, 'show', `${w.base}:${Y}`).split('\n');
    const jLines = new Set(mainJ.split('\n').map(l => l.replace(/,$/u, ''))); const yLines = new Set(mainY.split('\n'));
    const lostJ = baseJ.filter(l => !jLines.has(l)); const lostY = baseY.filter(l => !yLines.has(l));
    if (lostJ.length || lostY.length) return fail('lines-kept', `${where}: lost ${[...lostJ, ...lostY].join(' / ')}`);
    if (mainY.split('\n').filter(l => l.startsWith('  - {')).length !== w.pre.length + 4) return fail('final-main-yaml', `${where}:\n${mainY}`);
    return { seed, engine: ctx.engine, pre: w.pre.length, ...n, hitRate: hr.line, trace: w.trace };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rows: Array<Record<string, unknown>> = [];
  for (let k = 0; k < 5; k++) {
    const r = await scene(ctx, (ctx.seed + k) >>> 0);
    if ('ok' in r && r.ok === false) return r as SimWorldScenarioOutcome;
    rows.push(r);
  }
  ctx.recorder.event('land-smart-merge-registry', { engine: ctx.engine, rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-SMART-MERGE-REGISTRY',
  title: 'four hands add entries to the same registries (one reuses another\'s key with a new value) on a real git repo — DSP predicts 3 at claim · run-doctor tells the 2 later hands which PR lands first · review forecasts auto 2 / semantic 1 · the land graph hands every merge-conflict to the smart-merge refresh (registry key merge, untouched lines byte-identical): auto-merged 3 ⊕ 1 semantic rework case → landed 4 · refusals not handed to smart-merge 0',
  run,
}];
