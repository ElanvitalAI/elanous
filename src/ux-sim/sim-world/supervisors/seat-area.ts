// SIM-WORLD supervisors · SEAT-AREA-GUARD (0.3.39 P0 · Claude OP 11-28) — 11-28 measured: `eln seat pool` listed MK and UX
// (coordinators under OP, ladder depth 3) as general hands, so the resource steward (`[steward RO-n]`) and the 행정관 pushed any
// stalled P0 at an idle MK — RES-ABSORB-GUARDIAN · ELS-REMOTE-TAB-RELAY · ELN-OP-SELF-HEAL-LOOP · LAND-RECEIPT-RAW-RETENTION
// after the CEO (19:1x–19:3x) made MK the docs-P0 owner.
// Per seed (ctx.seed … ctx.seed+4): MK is ALWAYS the longest-idle seat (the incident's shape), UX and 2–3 TC hands idle in a
// seeded order; the board has infra P0 cells with no area (1–3, seeded), one docs P0 (MK's id namespace), one surface cell
// (UX — by path or by id, seeded) and one off-area cell for MK that names a non-MK path. The REAL policy file
// (graphs/policies/seat-roles.yaml) through the REAL reader (kit/seat-area) drives every REAL consumer:
//   planner   planNextActions (rule b) → pull hints: infra → a TC hand · docs → MK · surface → UX · each «area match: …»
//   table     buildMatchingTable (the resource steward's RO rows) → the same pairs
//   door      seatAssign → infra to MK refused `off-area` (no owner write, no mail) · docs to MK assigned, the mail carries
//             «area match: cell DOCS-… ~ DOCS-*» · a human's --force passes and says so
//   pull      workNext as MK → the docs cell, never an infra one · as a TC hand → an infra cell
//   steward   the REAL hand-steward body under ctx.engine (legacy = agent.yaml v2 step order · graph = supervisorTick) →
//             hints infra → TC · docs → MK · surface → UX
//   control   the pre-policy board (legacySeatRoles) hands the top infra P0 to MK — the defect this guard removes.
// Expected seats come from how the world was built (rule 11: independent literals), never from product code.
import { join } from 'node:path';
import { areaCellOf, cellAreaPaths, globMatch, legacySeatRoles, loadSeatRoles, seatRolesPath, seatTakesCell, type SeatRolesPolicy } from '../../../kit/seat-area/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentBody, type AgentPorts, type TickReport } from '../../../loop-agent/runtime.js';
import { cardFromCompiled, lintSupervisor, supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createBody as handBody, type Cell, type Hand, type HandStewardDeps, type Hint } from '../../../loop-agent/bodies/hand-steward.js';
import { planNextActions, type NaCell, type NaHand, type NextActionState } from '../../../loops/op-next-action.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { buildMatchingTable } from '../../../resource-opt/matching-table.js';
import type { HandPoolEntry } from '../../../seat/hand-pool.js';
import { seatAssign, type SeatAssignDeps } from '../../../seat/seat-assign.js';
import { workNext, type BoardCell } from '../../../steward/space/work-next.js';
import type { SimWorldEngine, SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const T0 = Date.parse('2026-11-28T10:20:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

/** mulberry32 — one reproducible stream per seed. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

type Want = 'TC' | 'MK' | 'UX' | 'not-MK';
interface WorldCell { readonly id: string; readonly title: string; readonly priority: 'P0' | 'P1'; readonly done: string; readonly want: Want; readonly ageMin: number }
interface World { readonly seats: Array<{ seat: string; idleMin: number }>; readonly cells: WorldCell[]; readonly tc: string[] }

function world(seed: number): World {
  const r = rng(seed);
  const tcN = 2 + Math.floor(r() * 2);
  const tc = Array.from({ length: tcN }, (_, i) => `TC-H-CX-${i + 2}`);
  // MK longest idle (the incident) · UX and the TC hands after it in a seeded order
  const rest = ['UX', ...tc].map((seat) => ({ seat, idleMin: 5 + Math.floor(r() * 30) }));
  const seats = [{ seat: 'MK', idleMin: 60 }, ...rest];
  const infraN = 1 + Math.floor(r() * 3);
  const infra: WorldCell[] = ['LAND-RECEIPT-RAW-RETENTION', 'RES-ABSORB-GUARDIAN', 'ELN-OP-SELF-HEAL-LOOP'].slice(0, infraN).map((id, i) => ({
    id: `${id}-S${seed}`, title: `infra P0 ${i}: receipts kept until land — no target path declared`, priority: 'P0' as const,
    done: `test universe receipt ${i} survives sweep`, want: 'TC' as const, ageMin: 400 - i })); // infra[0] = the oldest (top of the board)
  const docs: WorldCell = { id: `DOCS-USER-FIRST-S${seed}`, title: 'user-first docs on docs.elanous.ai', priority: 'P0', done: 'docs page live', want: 'MK', ageMin: 300 };
  const uxByPath = r() < 0.5;
  const ux: WorldCell = uxByPath
    ? { id: `SIDE-TAB-HANG-S${seed}`, title: '대상 경로: src/els/side-tab.ts — a tab never hangs on attach', priority: 'P0', done: 'attach 3/3 in the test universe', want: 'UX', ageMin: 200 }
    : { id: `PWA-REACHABLE-S${seed}`, title: 'PWA reachable on a narrow screen', priority: 'P0', done: 'narrow screenshot shows the composer', want: 'UX', ageMin: 200 };
  // names a path outside MK's areas: never MK (a TC hand or UX may take it)
  const offMk: WorldCell = { id: `LAND-GRAPH-TICK-S${seed}`, title: '대상 경로: src/land-graph/land-graph.ts — one tick per land', priority: 'P1', done: 'tick test green', want: 'not-MK', ageMin: 100 };
  return { seats, cells: [...infra, docs, ux, offMk], tc };
}

const fits = (w: World, cell: WorldCell, seat: string): boolean =>
  cell.want === 'TC' ? w.tc.includes(seat) : cell.want === 'not-MK' ? seat !== 'MK' : seat === cell.want;

const item = (c: WorldCell): ChecklistItem => ({ id: c.id, title: c.title, status: 'yellow', priority: c.priority, doneCriterion: c.done, updatedAt: iso(T0 - c.ageMin * 60_000), updatedBy: 'OP' } as ChecklistItem);

// ── planner (rule b) ─────────────────────────────────────────────────────────────────────────────────────────────
function planner(w: World, policy: SeatRolesPolicy): Map<string, { seat: string; evidence: string }> {
  const hands: NaHand[] = w.seats.map((s) => ({ seat: s.seat, home: 'OP', state: 'idle', since: T0 - s.idleMin * 60_000 }));
  const cells: NaCell[] = w.cells.map((c) => ({ id: c.id, title: c.title, status: 'yellow', priority: c.priority, doneCriterion: c.done, updatedAt: iso(T0 - c.ageMin * 60_000) }));
  const state: NextActionState = { now: iso(T0), version: '0.3.39', released: '0.3.38', cells, hands, directives: [], handRaises: [],
    land: { readyToLand: 0, landedLastHour: 3, mode: 'live' }, releases: [], bulletin: { ageMin: 5 },
    seatFit: (seat, cell) => { const f = seatTakesCell(seat, cell, policy); return f.ok ? f : { ok: false, reason: f.reason }; } };
  const out = new Map<string, { seat: string; evidence: string }>();
  for (const a of planNextActions(state).actions) if (a.do === 'pull' && a.target?.cell && a.target.seat) out.set(a.target.cell, { seat: a.target.seat, evidence: a.evidence });
  return out;
}

// ── seatAssign door ──────────────────────────────────────────────────────────────────────────────────────────────
function door(w: World, policy: SeatRolesPolicy) {
  const board = new Map(w.cells.map((c) => [c.id, item(c)] as const));
  const mails: Array<{ to: string; body: string }> = [];
  const owners: Array<{ cell: string; seat: string }> = [];
  const pool = (): HandPoolEntry[] => w.seats.map((s) => ({ seat: s.seat, home: 'OP', state: 'idle', lent: false, closeCandidate: false, since: T0 - s.idleMin * 60_000 }));
  const deps: SeatAssignDeps = {
    now: () => new Date(T0), coordinators: () => ({ hq: 'OP', spaces: [] }), federationSeats: () => new Set(['OP', ...w.seats.map((s) => s.seat)]),
    findCell: (id) => { const i = board.get(id); return i ? { version: '0.3.39', item: i } : undefined; },
    writers: () => [], assign: (_v, id, seat) => { owners.push({ cell: id, seat }); const i = board.get(id)!; board.set(id, { ...i, owner: seat }); return { from: null, outcome: 'assigned' }; },
    post: (m) => { mails.push({ to: m.to, body: m.body }); return { id: 700 + mails.length }; }, wake: async () => ({ result: 'injected' }),
    pool: () => ({ hosts: ['sim-host'], scope: 'sim', source: 'code-default' }), handPool: () => pool(), targetVersion: () => '0.3.39',
    seatFit: (seat, it) => seatTakesCell(seat, it, policy),
  };
  return { deps, mails, owners };
}

// ── workNext ───────────────────────────────────────────────────────────────────────────────────────────────────────
function pull(w: World, seat: string, policy: SeatRolesPolicy): string | null {
  const cells = new Map(w.cells.map((c) => [c.id, { id: c.id, title: c.title, status: 'yellow', priority: c.priority, doneCriterion: c.done, updatedAt: iso(T0 - c.ageMin * 60_000) } as BoardCell & { owner?: string }]));
  const r = workNext(seat, { now: () => T0, version: '0.3.39', cells: () => [...cells.values()], scopeOf: () => 'OP', lastActiveMs: () => undefined,
    isCoordinator: (s) => s === 'OP', isJudge: () => false, seatFit: (s, c) => seatTakesCell(s, c, policy),
    swap: (id, input) => { const c = cells.get(id); if (!c) return { outcome: 'missing' }; if ((c.owner ?? null) !== input.expectedOwner) return { outcome: 'lost' }; cells.set(id, { ...c, owner: input.to }); return { outcome: 'swapped' }; } });
  return r.code === 0 ? r.cell.id : null;
}

// ── hand-steward body under the engine ─────────────────────────────────────────────────────────────────────────────
async function tick(engine: SimWorldEngine, body: AgentBody, p: AgentPorts, t: Date): Promise<TickReport> {
  const card = loadCard('hand-steward');
  if (engine === 'graph') return (await supervisorTick(card, body, p, t)).report;
  const c = lintSupervisor('hand-steward').compiled;
  if (!c) throw new Error('hand-steward agent.yaml refused');
  return tickAgent(cardFromCompiled(card, c), body, p, t, { policies: c.policies });
}
/** The three cells of the incident (agent.yaml max_per_tick 3 — one tick acts on all of them). */
async function steward(engine: SimWorldEngine, root: string, w: World, board: readonly WorldCell[], policy: SeatRolesPolicy): Promise<Record<string, Hint>> {
  const hands: Hand[] = w.seats.map((s) => ({ seat: s.seat, state: 'idle', since: T0 - s.idleMin * 60_000 }));
  const cells: Cell[] = board.map((c) => ({ id: c.id, title: c.title, status: 'yellow', priority: c.priority, paths: [] }));
  const hints: Record<string, Hint> = {};
  const deps: HandStewardDeps = {
    readHands: () => hands, readCells: () => ({ version: '0.3.39', cells }), readHints: () => ({ ...hints }),
    hint: (cell, seat) => { hints[cell] = { seat, until: iso(T0 + 45 * 60_000) }; }, unhint: (cell) => { if (!hints[cell]) return false; delete hints[cell]; return true; },
    modelFor: () => ({ line: 'model: easy', tier: 'easy' }), post: (_k, _to, _b) => 900, wake: () => 'wake typed',
    seatFit: (seat, cell) => { const f = seatTakesCell(seat, cell, policy); return f.ok ? f : { ok: false, reason: f.reason }; },
  };
  const p: AgentPorts = { memory: fileAgentMemory(root, 'hand-steward', 'sim'), post: () => 901, beat: () => undefined, llm: null };
  await tick(engine, handBody({ stateRoot: root } as Parameters<typeof handBody>[0], deps), p, new Date(T0));
  return hints;
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadSeatRoles(seatRolesPath());
  const rows: Array<Record<string, unknown>> = [];
  for (let k = 0; k < 5; k++) {
    const seed = (ctx.seed + k) >>> 0;
    const w = world(seed);
    const infra = w.cells.filter((c) => c.want === 'TC');
    const docs = w.cells.find((c) => c.want === 'MK')!;
    const ux = w.cells.find((c) => c.want === 'UX')!;
    // planner
    const plan = planner(w, policy);
    for (const c of w.cells) {
      const got = plan.get(c.id);
      if (got && !fits(w, c, got.seat)) return fail('planner-off-area', `seed ${seed}: ${c.id} (${c.want}) hinted to ${got.seat}`);
      if (got && !got.evidence.includes('area match: ')) return fail('planner-no-area-line', `seed ${seed}: ${c.id} evidence «${got.evidence}»`);
    }
    if (plan.get(docs.id)?.seat !== 'MK') return fail('planner-docs-not-mk', `seed ${seed}: ${docs.id} → ${plan.get(docs.id)?.seat ?? 'none'}`);
    if (plan.get(ux.id)?.seat !== 'UX') return fail('planner-ux-not-ux', `seed ${seed}: ${ux.id} → ${plan.get(ux.id)?.seat ?? 'none'}`);
    if (!w.tc.includes(plan.get(infra[0]!.id)?.seat ?? '')) return fail('planner-infra-not-tc', `seed ${seed}: ${infra[0]!.id} → ${plan.get(infra[0]!.id)?.seat ?? 'none'}`);
    // matching table (resource steward rows)
    const table = buildMatchingTable({ now: T0, version: '0.3.39', hqSeat: 'OP', panes: w.seats.map((s) => ({ seat: s.seat, state: 'IDLE', since: T0 - s.idleMin * 60_000 })),
      cells: w.cells.map((c) => ({ id: c.id, title: c.title, status: 'yellow', priority: c.priority, updatedAt: iso(T0 - c.ageMin * 60_000) })), prs: [], greenLanes: [], judgeQueue: [],
      seatFit: (seat, id) => { const c = w.cells.find((x) => x.id === id); return c ? seatTakesCell(seat, item(c), policy) : { ok: true }; } });
    for (const row of table.rows) {
      if (row.kind !== 'assign') continue;
      const c = w.cells.find((x) => x.id === row.cell)!;
      if (!fits(w, c, row.seat)) return fail('table-off-area', `seed ${seed}: ${row.id} ${row.cell} (${c.want}) → ${row.seat}`);
    }
    const tableMk = table.rows.find((r) => r.kind === 'assign' && r.seat === 'MK');
    if (!tableMk || tableMk.kind !== 'assign' || tableMk.cell !== docs.id) return fail('table-mk-not-docs', `seed ${seed}: MK row ${JSON.stringify(tableMk ?? null)}`);
    // the door
    const d = door(w, policy);
    const refused = await seatAssign({ seat: 'MK', cellId: infra[0]!.id, actor: 'OP', caller: 'sim' }, d.deps);
    if (refused.ok || refused.code !== 'off-area') return fail('door-infra-to-mk', `seed ${seed}: ${JSON.stringify(refused).slice(0, 200)}`);
    if (d.owners.length || d.mails.length) return fail('door-refusal-wrote', `seed ${seed}: owners ${d.owners.length} · mails ${d.mails.length}`);
    const ok = await seatAssign({ seat: 'MK', cellId: docs.id, actor: 'OP', caller: 'sim' }, d.deps);
    if (!ok.ok) return fail('door-docs-refused', `seed ${seed}: ${ok.reason}`);
    if (!d.mails[0]?.body.includes(`area match: cell ${docs.id} ~ DOCS-*`)) return fail('door-mail-no-area', `seed ${seed}: ${d.mails[0]?.body.split('\n').slice(0, 6).join(' | ')}`);
    const forced = await seatAssign({ seat: 'MK', cellId: infra[0]!.id, actor: 'OP', caller: 'sim', force: true, why: 'OP: human override past the area guard' }, d.deps);
    if (!forced.ok || !d.mails[1]?.body.includes('area match: none — forced by OP')) return fail('door-force', `seed ${seed}: ${JSON.stringify(forced).slice(0, 160)}`);
    // pull
    const mkPull = pull(w, 'MK', policy);
    if (mkPull !== docs.id) return fail('pull-mk', `seed ${seed}: MK work next → ${mkPull}`);
    const tcPull = pull(w, w.tc[0]!, policy);
    if (!infra.some((c) => c.id === tcPull)) return fail('pull-tc', `seed ${seed}: ${w.tc[0]} work next → ${tcPull}`);
    // the hand-steward body under the engine
    const hints = await steward(ctx.engine, join(ctx.universeRoot, `s${seed}-${ctx.engine}`), w, [infra[0]!, docs, ux], policy);
    for (const [cell, h] of Object.entries(hints)) {
      const c = w.cells.find((x) => x.id === cell)!;
      if (!fits(w, c, h.seat)) return fail('steward-off-area', `seed ${seed} ${ctx.engine}: ${cell} (${c.want}) hinted to ${h.seat}`);
    }
    if (hints[docs.id]?.seat !== 'MK' || hints[ux.id]?.seat !== 'UX' || !w.tc.includes(hints[infra[0]!.id]?.seat ?? '')) {
      return fail('steward-pairs', `seed ${seed} ${ctx.engine}: ${JSON.stringify(hints)}`);
    }
    // control: the pre-policy board gives MK (longest idle) the top infra P0
    const before = planner(w, legacySeatRoles());
    if (before.get(infra[0]!.id)?.seat !== 'MK') return fail('control-not-reproduced', `seed ${seed}: pre-policy ${infra[0]!.id} → ${before.get(infra[0]!.id)?.seat ?? 'none'}`);
    rows.push({ seed, engine: ctx.engine, tc: w.tc.length, infra: infra.length, ux: ux.id, hinted: Object.keys(hints).length, tableAssign: table.rows.filter((r) => r.kind === 'assign').length });
  }
  ctx.recorder.event('seat-area-guard', { rows });
  return { ok: true };
}

// ── SUP-SEAT-AREA-ALL-PATHS (SEAT-AREA-GUARD-ALL-PATHS · 11-29) ──────────────────────────────────────────────────────────
// 11-29 03:49 KST measured: `[tui] resource steward-assigned {"seat":"MK","cell":"RELEASE-GRAPH-POSTPUB-SOFTFAILS-0337"}` — the
// second time that night (16:24Z · 18:49Z), the mail saying «area match: path release/public/내부 문서 `0.3.37` ~
// release/public/**»: ONE docs path in a release-graph code cell's body was enough. Per seed: MK longest idle · UX ⊕ TC hands
// in a seeded order · the board holds the incident cell (its real title/body/done-when · a seeded suffix) ⊕ a mixed MK cell
// (labelled release/next.md ⊕ a seeded src/release-loop/ code path) ⊕ a mixed UX cell (src/els/ ⊕ src/land-graph/) ⊕ an
// all-docs MK cell (website/ ⊕ release/next.md · no MK id namespace) — the one MK may take. Same REAL consumers as above.
// Control: the incident cell names at least one path inside MK's areas (what the any-path rule passed).
const INCIDENT_TITLE = 'release graph post-publish soft fails: docs HEAD-not-on-main · traffic-knob restore not allowlisted · dev-bump scope-revert-guard · update-all operator-seat-required';
const INCIDENT_BODY = '0.3.37 run: docs step refuses because cut head 3fe9928 is not on origin/main (deploy from main or allow release head); traffic-restore calls traffic-knob.sh restore which is not in the allow list; dev-bump 0.3.38-dev.0 pr land --hold refused by scope-revert-guard (integrations/acp-registry/elanous/agent.json) so main stays 0.3.37-dev.0; els update-all refuses outside the operator seat; verify fails only on missing release/public/docs/releases/0.3.37.md.';
type WantAll = 'MK' | 'not-MK' | 'not-UX';
interface AllCell { readonly id: string; readonly title: string; readonly body: string; readonly priority: 'P0' | 'P1'; readonly done: string; readonly want: WantAll; readonly ageMin: number }

function allWorld(seed: number): { seats: Array<{ seat: string; idleMin: number }>; cells: AllCell[]; tc: string[] } {
  const r = rng(seed ^ 0x5eed);
  const tc = Array.from({ length: 2 + Math.floor(r() * 2) }, (_, i) => `TC-H-POOL-${i + 1}`);
  const seats = [{ seat: 'MK', idleMin: 60 }, ...['UX', ...tc].map((seat) => ({ seat, idleMin: 5 + Math.floor(r() * 30) }))];
  const code = ['src/release-loop/docs-node.ts', 'scripts/release-loop/version-node.ts', 'src/els/update-all.ts'][Math.floor(r() * 3)]!;
  const cells: AllCell[] = [
    { id: `RELEASE-GRAPH-POSTPUB-SOFTFAILS-S${seed}`, title: INCIDENT_TITLE, body: INCIDENT_BODY, priority: 'P1', done: 'next release run has docs, traffic-restore, dev-bump, update-all, verify rc=0', want: 'not-MK', ageMin: 500 },
    { id: `POSTPUB-NOTES-FIX-S${seed}`, title: 'post-publish notes step', body: `대상 경로: release/next.md\nthe writer lives in ${code}`, priority: 'P1', done: 'notes step rc=0', want: 'not-MK', ageMin: 400 },
    { id: `TAB-LAND-HOOK-S${seed}`, title: '대상 경로: src/els/side-tab.ts', body: 'the tab calls src/land-graph/land-graph.ts on close', priority: 'P1', done: 'close 3/3', want: 'not-UX', ageMin: 300 },
    { id: `PUBLIC-START-PAGE-S${seed}`, title: 'start page for new members', body: 'edit website/docs/start.md and release/next.md', priority: 'P1', done: 'page live', want: 'MK', ageMin: 100 },
  ];
  return { seats, cells, tc };
}

async function runAllPaths(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadSeatRoles(seatRolesPath());
  const mkPaths = policy.seats.find((x) => x.key === 'MK')?.rule.areas?.paths ?? [];
  const rows: Array<Record<string, unknown>> = [];
  for (let k = 0; k < 5; k++) {
    const seed = (ctx.seed + k) >>> 0;
    const w = allWorld(seed);
    const fitsAll = (c: AllCell, seat: string): boolean => c.want === 'MK' ? seat === 'MK' : c.want === 'not-MK' ? seat !== 'MK' : seat !== 'UX';
    const it = (c: AllCell): ChecklistItem => ({ id: c.id, title: c.title, body: c.body, status: 'yellow', priority: c.priority, doneCriterion: c.done, updatedAt: iso(T0 - c.ageMin * 60_000), updatedBy: 'OP' } as ChecklistItem);
    const incident = w.cells[0]!;
    const allDocs = w.cells.find((c) => c.want === 'MK')!;
    // control: the any-path rule had a docs path to match
    if (!cellAreaPaths(it(incident)).some((p) => mkPaths.some((g) => globMatch(g, p)))) return fail('control-no-docs-path', `seed ${seed}: ${cellAreaPaths(it(incident)).join(' · ')}`);
    // the door: incident → MK refused off-area, the reason names a path outside, nothing written
    const board = new Map(w.cells.map((c) => [c.id, it(c)] as const));
    const mails: Array<{ to: string; body: string }> = [];
    const owners: string[] = [];
    const deps: SeatAssignDeps = {
      now: () => new Date(T0), coordinators: () => ({ hq: 'OP', spaces: [] }), federationSeats: () => new Set(['OP', ...w.seats.map((x) => x.seat)]),
      findCell: (id) => { const i = board.get(id); return i ? { version: '0.3.39', item: i } : undefined; },
      writers: () => [], assign: (_v, id, seat) => { owners.push(`${id}@${seat}`); board.set(id, { ...board.get(id)!, owner: seat }); return { from: null, outcome: 'assigned' }; },
      post: (m) => { mails.push({ to: m.to, body: m.body }); return { id: 800 + mails.length }; }, wake: async () => ({ result: 'injected' }),
      pool: () => ({ hosts: ['sim-host'], scope: 'sim', source: 'code-default' }), targetVersion: () => '0.3.39',
      handPool: () => w.seats.map((x) => ({ seat: x.seat, home: 'OP', state: 'idle', lent: false, closeCandidate: false, since: T0 - x.idleMin * 60_000 })),
      seatFit: (seat, i) => seatTakesCell(seat, i, policy),
    };
    for (const c of w.cells.filter((x) => x.want === 'not-MK')) {
      const res = await seatAssign({ seat: 'MK', cellId: c.id, actor: 'OP', caller: 'resource-steward' }, deps);
      if (res.ok || res.code !== 'off-area' || !res.reason.includes('every path must fit')) return fail('door-mixed-to-mk', `seed ${seed}: ${c.id} ${JSON.stringify(res).slice(0, 240)}`);
    }
    const uxRes = await seatAssign({ seat: 'UX', cellId: w.cells[2]!.id, actor: 'OP', caller: 'resource-steward' }, deps);
    if (uxRes.ok || uxRes.code !== 'off-area') return fail('door-mixed-to-ux', `seed ${seed}: ${JSON.stringify(uxRes).slice(0, 200)}`);
    if (owners.length || mails.length) return fail('door-refusal-wrote', `seed ${seed}: owners ${owners.join(',')} · mails ${mails.length}`);
    const ok = await seatAssign({ seat: 'MK', cellId: allDocs.id, actor: 'OP', caller: 'resource-steward' }, deps);
    if (!ok.ok || !mails[0]?.body.includes('area match: all 2 paths website/docs/start.md ~ website/** · release/next.md ~ release/next.md')) return fail('door-all-docs', `seed ${seed}: ${ok.ok ? mails[0]?.body.split('\n').slice(0, 6).join(' | ') : ok.reason}`);
    // planner (rule b)
    const hands: NaHand[] = w.seats.map((x) => ({ seat: x.seat, home: 'OP', state: 'idle', since: T0 - x.idleMin * 60_000 }));
    const naCells: NaCell[] = w.cells.map((c) => ({ id: c.id, title: c.title, body: c.body, status: 'yellow', priority: c.priority, doneCriterion: c.done, updatedAt: iso(T0 - c.ageMin * 60_000) }));
    const plan = planNextActions({ now: iso(T0), version: '0.3.39', released: '0.3.38', cells: naCells, hands, directives: [], handRaises: [],
      land: { readyToLand: 0, landedLastHour: 3, mode: 'live' }, releases: [], bulletin: { ageMin: 5 },
      seatFit: (seat, cell) => { const f = seatTakesCell(seat, cell, policy); return f.ok ? f : { ok: false, reason: f.reason }; } });
    const pulls = plan.actions.filter((a) => a.do === 'pull' && a.target?.cell && a.target.seat);
    for (const a of pulls) { const c = w.cells.find((x) => x.id === a.target!.cell)!; if (!fitsAll(c, a.target!.seat!)) return fail('planner-off-area', `seed ${seed}: ${c.id} → ${a.target!.seat}`); }
    if (pulls.find((a) => a.target!.cell === allDocs.id)?.target?.seat !== 'MK') return fail('planner-docs-not-mk', `seed ${seed}: ${JSON.stringify(pulls.map((a) => a.target))}`);
    // matching table (the resource steward's RO rows)
    const table = buildMatchingTable({ now: T0, version: '0.3.39', hqSeat: 'OP', panes: w.seats.map((x) => ({ seat: x.seat, state: 'IDLE', since: T0 - x.idleMin * 60_000 })),
      cells: w.cells.map((c) => ({ id: c.id, title: c.title, status: 'yellow', priority: c.priority, updatedAt: iso(T0 - c.ageMin * 60_000) })), prs: [], greenLanes: [], judgeQueue: [],
      seatFit: (seat, id) => { const c = w.cells.find((x) => x.id === id); return c ? seatTakesCell(seat, it(c), policy) : { ok: true }; } });
    for (const row of table.rows) if (row.kind === 'assign' && !fitsAll(w.cells.find((x) => x.id === row.cell)!, row.seat)) return fail('table-off-area', `seed ${seed}: ${row.id} ${row.cell} → ${row.seat}`);
    const mkRow = table.rows.find((x) => x.kind === 'assign' && x.seat === 'MK');
    if (!mkRow || mkRow.kind !== 'assign' || mkRow.cell !== allDocs.id) return fail('table-mk-not-docs', `seed ${seed}: ${JSON.stringify(mkRow ?? null)}`);
    // work next as MK: the all-docs cell, never a mixed one
    const bcells = new Map(w.cells.map((c) => [c.id, { ...it(c) } as unknown as BoardCell & { owner?: string }]));
    const wn = workNext('MK', { now: () => T0, version: '0.3.39', cells: () => [...bcells.values()], scopeOf: () => 'OP', lastActiveMs: () => undefined,
      isCoordinator: (x) => x === 'OP', isJudge: () => false, seatFit: (x, c) => seatTakesCell(x, c, policy),
      swap: (id, input) => { const c = bcells.get(id); if (!c) return { outcome: 'missing' }; if ((c.owner ?? null) !== input.expectedOwner) return { outcome: 'lost' }; bcells.set(id, { ...c, owner: input.to } as BoardCell & { owner?: string }); return { outcome: 'swapped' }; } });
    if (wn.code !== 0 || wn.cell.id !== allDocs.id) return fail('pull-mk', `seed ${seed}: MK work next → ${wn.code === 0 ? wn.cell.id : `rc ${wn.code} ${wn.line.slice(0, 80)}`}`);
    // hand steward under the engine — cells carry areaPaths the way readCells builds them; seatFit through areaCellOf (the live wrapper)
    const shCells: Cell[] = w.cells.map((c) => ({ id: c.id, title: c.title, status: 'yellow', priority: c.priority, paths: [], areaPaths: cellAreaPaths(it(c)) }));
    const hints: Record<string, Hint> = {};
    const shDeps: HandStewardDeps = {
      readHands: () => w.seats.map((x) => ({ seat: x.seat, state: 'idle', since: T0 - x.idleMin * 60_000 })), readCells: () => ({ version: '0.3.39', cells: shCells }),
      readHints: () => ({ ...hints }), hint: (cell, seat) => { hints[cell] = { seat, until: iso(T0 + 45 * 60_000) }; }, unhint: (cell) => { if (!hints[cell]) return false; delete hints[cell]; return true; },
      modelFor: () => ({ line: 'model: easy', tier: 'easy' }), post: () => 900, wake: () => 'wake typed',
      seatFit: (seat, cell) => { const f = seatTakesCell(seat, areaCellOf(cell), policy); return f.ok ? f : { ok: false, reason: f.reason }; },
    };
    const p: AgentPorts = { memory: fileAgentMemory(join(ctx.universeRoot, `all-s${seed}-${ctx.engine}`), 'hand-steward', 'sim'), post: () => 901, beat: () => undefined, llm: null };
    await tick(ctx.engine, handBody({ stateRoot: join(ctx.universeRoot, `all-s${seed}-${ctx.engine}`) } as Parameters<typeof handBody>[0], shDeps), p, new Date(T0));
    for (const [cell, h] of Object.entries(hints)) { const c = w.cells.find((x) => x.id === cell)!; if (!fitsAll(c, h.seat)) return fail('steward-off-area', `seed ${seed} ${ctx.engine}: ${cell} hinted to ${h.seat}`); }
    if (Object.values(hints).filter((h) => h.seat === 'MK').length > 1) return fail('steward-mk-twice', `seed ${seed}: ${JSON.stringify(hints)}`);
    rows.push({ seed, engine: ctx.engine, tc: w.tc.length, hinted: Object.keys(hints).length, mkHint: Object.entries(hints).find(([, h]) => h.seat === 'MK')?.[0] ?? null, tableAssign: table.rows.filter((x) => x.kind === 'assign').length });
  }
  ctx.recorder.event('seat-area-all-paths', { rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUP-SEAT-AREA-GUARD',
  title: 'idle MK + infra P0 → a TC hand, never MK · docs P0 → MK · surface cell → UX — planner · matching table · seat assign door · work next · hand steward (seat-roles.yaml)',
  run,
}, {
  id: 'SUP-SEAT-AREA-ALL-PATHS',
  title: 'one docs path beside code paths is not MK\'s cell (RELEASE-GRAPH-POSTPUB-SOFTFAILS-0337 shape) · an all-docs cell is — seat assign door · planner · matching table · work next · hand steward',
  run: runAllPaths,
}];
