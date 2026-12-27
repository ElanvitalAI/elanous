// HOT-FILE-SPLIT-FROM-OVERLAP — the test universe (synthetic E4): five sets of PRs over seven days overlap (medium / strong) on
// the same hot file → ONE split cell (owner TC · window weight · feature pairs) · a split event → before/after with a decrease ·
// the failure paths: map unreadable → judgment-failed receipt · cell write fails → failure receipt, no registered row · an empty
// map → no registered row. Expected values are literals counted from how the universe is built (rule 11).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { brain, loadDoctor } from '../bottleneck-doctor/live.js';
import { brain as splitBrain } from '../bottleneck-doctor/live-brain.js';
import { loadDoctor as splitLoadDoctor } from '../bottleneck-doctor/live-policy.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseLivenessPolicy } from '../pin-liveness/index.js';
import { acquireTickLock } from '../tick-lock/index.js';
import { buildOverlapMap, loadOverlapPolicy, parseOverlapPolicy, type FeatureNode, type OverlapMap } from './index.js';
import { appendHotSplitRow, fileHeat, foldHotSplitLedger, heatRows, hotSplitCandidates, hotSplitCellId, hotSplitEvent, hotSplitTick, loadSplitReceiptPolicy, parseSplitReceiptPolicy, readHotSplitRows, splitStructureReceipt, windowHeat, type HotSplitCell, type HotSplitIo, type HotSplitRow } from './hot-split.js';
import { readSimWorldExpectTable } from '../../ux-sim/sim-world/expect-load.js';
import { liveHotSplitIo } from './live.js';

const BASE = `schema: feature-overlap-policy/1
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
`;
// 출처: #40886 (FEATURE-OVERLAP-MAP literal policy) ⊕ HOT-FILE-SPLIT-FROM-OVERLAP hot_file_split block (src/kit/feature-overlap/policy.yaml)
const HOT_SPLIT_RULES = 'hot_file_split: { window_days: 7, levels: [medium, strong], min_weight_sum: 1.5, min_days: 3, min_pairs: 2, owner: TC, priority: P2, max_cells_per_tick: 2 }\n';
const POLICY = parseOverlapPolicy(BASE + HOT_SPLIT_RULES);
const HS = POLICY.hotFileSplit;
const LIVE = parseLivenessPolicy(`schema: pin-liveness-policy/1
kinds:
  overlap.claimed:   { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 0.5 }
  overlap.pr-opened: { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 0.5 }
  overlap.ready:     { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 0.5 }
`);
const HOT = 'src/kit/mail-route/digest.ts';
const COLD = 'src/kit/mail-route/cold.ts';
const PIECE = 'src/kit/mail-route/digest-fold.ts';
const T0 = Date.parse('2026-11-20T00:00:00.000Z');
const DAY = 24 * 60 * 60_000;
const HOUR = 60 * 60_000;

test('fold preserves decisions at intra-day boundaries and all event rows', () => {
  const root = mkdtempSync(join(tmpdir(), 'hot-fold-'));
  try {
    const heat = (hours: number, weight: number, pair: string): HotSplitRow => ({ kind: 'heat', at: new Date(T0 + hours * HOUR).toISOString(), file: HOT, weight, pairs: [pair] });
    const events: HotSplitRow[] = [
      { kind: 'registered', at: new Date(T0).toISOString(), file: HOT, cell: 'c', owner: 'TC', weight: 3, days: 2, pairs: ['x'] },
      { kind: 'split', at: new Date(T0 + 2 * HOUR).toISOString(), file: HOT, cell: 'c', before: 3, why: 'test' },
      { kind: 'measured', at: new Date(T0 + 8 * DAY).toISOString(), file: HOT, cell: 'c', before: 3, after: 2, decreased: true },
    ];
    for (const row of [heat(1, 9, 'x'), heat(3, 1, 'y'), heat(5, 2, 'z'), ...events]) appendHotSplitRow(root, row);
    const before = readHotSplitRows(root);
    const lock = acquireTickLock(join(root, 'feature-overlap'), new Date(), { fileName: 'hot-split.lock' });
    if (lock.held) throw new Error('test could not acquire lock');
    try {
      expect(foldHotSplitLedger(root, 1)).toBe(false);
      expect(() => appendHotSplitRow(root, events[0]!)).toThrow('ledger busy');
      expect(readHotSplitRows(root)).toEqual(before);
    } finally { lock.release(); }
    expect(foldHotSplitLedger(root, 1)).toBe(true);
    const after = readHotSplitRows(root);
    const kept: HotSplitRow[] = after.filter(r => r.kind !== 'heat');
    expect(kept).toEqual(events);
    expect(windowHeat(after, HOT, T0 + 2 * HOUR, T0 + 4 * HOUR)).toEqual(windowHeat(before, HOT, T0 + 2 * HOUR, T0 + 4 * HOUR));
    expect(hotSplitCandidates(after, HS, T0 + 5 * HOUR)).toEqual(hotSplitCandidates(before, HS, T0 + 5 * HOUR));
    const lines = readFileSync(join(root, 'feature-overlap', 'hot-split.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x));
    expect(lines.filter(x => x.kind === 'heat-fold')).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('windowed ledger retains pending split measurements and preserves candidates', () => {
  const root = mkdtempSync(join(tmpdir(), 'hot-window-'));
  try {
    const heat = (d: number, file = HOT): HotSplitRow => ({ kind: 'heat', at: new Date(T0 + d * DAY).toISOString(), file, weight: 2, pairs: ['a', 'b'] });
    const split: HotSplitRow = { kind: 'split', at: new Date(T0 + DAY).toISOString(), file: COLD, cell: 'c', before: 3, why: 'test' };
    for (const row of [heat(0), split, heat(2, COLD), heat(8), heat(9), heat(10)]) appendHotSplitRow(root, row);
    const nowMs = T0 + 11 * DAY;
    const full = readHotSplitRows(root), window = readHotSplitRows(root, { nowMs, windowDays: 7 });
    expect(window).not.toContainEqual(heat(0));
    expect(window).toContainEqual(heat(2, COLD));
    expect(hotSplitCandidates(window, HS, nowMs)).toEqual(hotSplitCandidates(full, HS, nowMs));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

const node = (n: number, stage: FeatureNode['stage'], files: string[], atMs: number): FeatureNode =>
  ({ id: `pr:${n}`, stage, pr: n, head: `h${n}`, files, evidence: [{ source: 'push', atMs }] });
/** One set of two PRs on `files`: medium = both pr-opened (0.7 × 0.7 × file 1 = 0.49) · strong = both ready with a real
 *  merge-tree conflict on the first file (0.9 × 0.9 × conflict 3 = 2.43). */
const set = (a: number, level: 'medium' | 'strong', files: string[], atMs: number): FeatureNode[] =>
  [node(a, level === 'strong' ? 'ready' : 'pr-opened', files, atMs), node(a + 1, level === 'strong' ? 'ready' : 'pr-opened', files, atMs)];
const mapOf = (nodes: FeatureNode[], atMs: number): OverlapMap => buildOverlapMap(nodes, POLICY, LIVE, atMs, (a, b) => (a.files[0] && b.files.includes(a.files[0]) ? [a.files[0]] : null));

function universe() {
  const rows: HotSplitRow[] = []; const cells: HotSplitCell[] = []; const logs: Array<{ event: string; data: Record<string, unknown> }> = [];
  let map: OverlapMap | Error = { at: '', nodes: [], edges: [], suspects: [], ended: [] };
  let failCell: string | null = null;
  const io: HotSplitIo = {
    readMap() { if (map instanceof Error) throw map; return map; },
    readRows: () => [...rows],
    append: (r) => { rows.push(r); },
    addCell: (c) => { if (failCell) throw new Error(failCell); cells.push(c); },
    log: (event, data) => { logs.push({ event, data: { ...data } }); },
  };
  return { rows, cells, logs, io, setMap: (m: OverlapMap | Error) => { map = m; }, failCells: (why: string | null) => { failCell = why; } };
}

describe('hot-split — policy', () => {
  test('hot_file_split is required and validated · the shipped policy carries a 7-day window owned by TC', () => {
    expect(() => parseOverlapPolicy(BASE)).toThrow(/hot_file_split required/);
    expect(() => parseOverlapPolicy(BASE + HOT_SPLIT_RULES.replace('[medium, strong]', '[weak]'))).toThrow(/levels/);
    expect(() => parseOverlapPolicy(BASE + HOT_SPLIT_RULES.replace(', max_cells_per_tick: 2', ''))).toThrow(/max_cells_per_tick/);
    const shipped = loadOverlapPolicy().hotFileSplit;
    expect([shipped.windowDays, shipped.owner, shipped.levels.join(',')]).toEqual([7, 'TC', 'medium,strong']);
  });
});

describe('hot-split — five sets of PRs over seven days on one hot file (test universe)', () => {
  test('→ one split cell (owner TC · window weight · pairs) · a split event → before/after decreases', () => {
    const u = universe();
    // five sets on days 0 · 1 · 3 · 4 · 6 (strong on 1 and 4) · a cold file overlaps once (day 0) · two ticks a day
    const sets: Array<[number, number, 'medium' | 'strong']> = [[0, 101, 'medium'], [1, 103, 'strong'], [3, 105, 'medium'], [4, 107, 'strong'], [6, 109, 'medium']];
    const registered: string[] = [];
    for (const [d, n, level] of sets) {
      for (const h of [10, 14]) {
        const at = T0 + d * DAY + h * HOUR;
        u.setMap(mapOf([...set(n, level, [HOT], at), ...(d === 0 ? set(201, 'medium', [COLD], at) : [])], at));
        for (const r of hotSplitTick(u.io, HS, new Date(at))) if (r.event === 'registered') registered.push(`${d}:${r.cell}`);
      }
    }
    // the second tick of a day adds no heat row (a day keeps its max · never inflated)
    expect(u.rows.flatMap(r => (r.kind === 'heat' ? [`${r.file === HOT ? 'hot' : 'cold'}:${r.weight}`] : []))).toEqual(['cold:0.49', 'hot:0.49', 'hot:2.43', 'hot:0.49', 'hot:2.43', 'hot:0.49']);
    // registered once, on day 3 (3 days · 0.49 + 2.43 + 0.49 = 3.41 ≥ 1.5 · 3 pairs) · days 4 and 6: one open cell per file
    const id = hotSplitCellId(HOT);
    expect(id).toMatch(/^HOT-FILE-SPLIT-DIGEST-[0-9A-F]{6}$/);
    expect(registered).toEqual([`3:${id}`]);
    expect(u.cells.length).toBe(1);
    const cell = u.cells[0]!;
    expect([cell.owner, cell.priority, cell.dispatchKind, cell.doneProof.universe, cell.doneProof.command]).toEqual(['TC', 'P2', 'code', 'test', 'bun test src/kit/feature-overlap/hot-split.test.ts']);
    expect(cell.title).toBe(`핫파일 분리 리팩터 — ${HOT} (7일 겹침 무게 3.41 · 3일 · 기능 쌍 3)`);
    expect(cell.doneCriterion).toContain('책임 단위');
    expect(cell.doneCriterion).not.toContain('무게가 분리 전');
    expect(cell.body).toContain('겹친 기능 쌍: #101 × #102 · #103 × #104 · #105 × #106');
    const reg = u.rows.filter(r => r.kind === 'registered');
    expect(reg).toEqual([{ kind: 'registered', at: new Date(T0 + 3 * DAY + 10 * HOUR).toISOString(), file: HOT, cell: id, owner: 'TC', weight: 3.41, days: 3, pairs: ['#101 × #102', '#103 × #104', '#105 × #106'] }]);
    expect(u.logs.filter(l => l.event === 'registered').map(l => [l.data.cell, l.data.owner, l.data.weight])).toEqual([[id, 'TC', 3.41]]);

    // the split event (day 6 + 12 h): before = the 7-day window weight 0.49 + 2.43 + 0.49 + 2.43 + 0.49 = 6.33
    const splitAt = T0 + 6 * DAY + 12 * HOUR;
    const split = hotSplitEvent(u.io, HS, HOT, new Date(splitAt), 'injected');
    expect([split.event, split.cell, split.before]).toEqual(['split', id, 6.33]);
    // the next window: the split pieces carry the features · one medium set still touches the old file (day 9)
    for (const [d, n, files] of [[8, 121, [PIECE]], [9, 123, [HOT]], [11, 125, [PIECE]]] as Array<[number, number, string[]]>) {
      const at = T0 + d * DAY + 10 * HOUR;
      u.setMap(mapOf(set(n, 'medium', files, at), at));
      expect(hotSplitTick(u.io, HS, new Date(at)).map(r => r.event)).toEqual(['none']);
    }
    // one window after the split: measured before 6.33 → after 0.49 (decreased) · no second cell for the old file
    const at = splitAt + 7 * DAY;
    u.setMap({ at: '', nodes: [], edges: [], suspects: [], ended: [] });
    const measured = hotSplitTick(u.io, HS, new Date(at));
    expect(measured.map(r => [r.event, r.file, r.before, r.after, r.decreased])).toEqual([['measured', HOT, 6.33, 0.49, true]]);
    expect(measured[0]!.line).toBe(`분리 효과 ${HOT} — 7일 겹침 무게 6.33 → 0.49 (감소)`);
    expect(u.logs.map(l => l.event)).toEqual(['registered', 'split', 'measured']);
    expect(hotSplitTick(u.io, HS, new Date(at + HOUR)).map(r => r.event)).toEqual(['none']);
    expect(u.cells.length).toBe(1);
  });

  test('a registered cell that goes green is the split event (cellDone) · the next round gets its own id', () => {
    const u = universe();
    let green = false;
    u.io.cellDone = () => green;
    for (let d = 0; d < 3; d++) {
      const at = T0 + d * DAY;
      u.setMap(mapOf(set(301 + 2 * d, 'strong', [HOT], at), at));
      hotSplitTick(u.io, HS, new Date(at));
    }
    expect(u.cells.map(c => c.id)).toEqual([hotSplitCellId(HOT)]);
    green = true;
    const at = T0 + 3 * DAY;
    u.setMap({ at: '', nodes: [], edges: [], suspects: [], ended: [] });
    const r = hotSplitTick(u.io, HS, new Date(at));
    expect(r.map(x => [x.event, x.cell, x.before])).toEqual([['split', hotSplitCellId(HOT), 7.29]]);
    expect(hotSplitCellId(HOT, 2)).toBe(`${hotSplitCellId(HOT)}-R2`);
    expect(hotSplitCellId('src/orchestrator.ts')).not.toBe(hotSplitCellId(HOT));
  });
});

describe('hot-split — failure paths', () => {
  // three strong days already on the ledger (7.29 · 3 days · 3 pairs) — enough to register
  const seed = (u: ReturnType<typeof universe>) => {
    for (let d = 0; d < 3; d++) u.rows.push({ kind: 'heat', at: new Date(T0 + d * DAY).toISOString(), file: HOT, weight: 2.43, pairs: [`#${401 + 2 * d} × #${402 + 2 * d}`] });
  };

  test('(a) the overlap map cannot be read → a «registration judgment failed» receipt · nothing written', () => {
    const u = universe(); seed(u);
    u.setMap(new Error('gh snapshot unreadable'));
    const r = hotSplitTick(u.io, HS, new Date(T0 + 3 * DAY));
    expect(r.map(x => [x.event, x.ok, x.reason])).toEqual([['judge-failed', false, 'gh snapshot unreadable']]);
    expect(r[0]!.line).toContain('핫파일 분리 등록 판단 실패');
    expect([u.rows.length, u.cells.length, u.logs.map(l => l.event).join(',')]).toEqual([3, 0, 'judge-failed']);
  });

  test('(b) the cell write fails → a failure receipt and no registered row · the next tick registers', () => {
    const u = universe(); seed(u);
    u.failCells('checklist ledger locked');
    const r = hotSplitTick(u.io, HS, new Date(T0 + 3 * DAY));
    expect(r.map(x => [x.event, x.ok, x.cell, x.reason])).toEqual([['write-failed', false, hotSplitCellId(HOT), 'checklist ledger locked']]);
    expect(u.rows.filter(x => x.kind === 'registered').length).toBe(0);
    expect(u.cells.length).toBe(0);
    u.failCells(null);
    expect(hotSplitTick(u.io, HS, new Date(T0 + 3 * DAY + HOUR)).map(x => x.event)).toEqual(['registered']);
    expect(u.rows.filter(x => x.kind === 'registered').length).toBe(1);
  });

  test('(c) an empty overlap input → no heat · no registered row', () => {
    const u = universe();
    for (let d = 0; d < 7; d++) {
      const r = hotSplitTick(u.io, HS, new Date(T0 + d * DAY));
      expect(r.map(x => [x.event, x.reason])).toEqual([['none', 'no-overlap']]);
    }
    expect([u.rows.length, u.cells.length, u.logs.length]).toEqual([0, 0, 0]);
  });

  test('weak edges are not heat · under the bounds (two medium days) → no cell', () => {
    const at = T0;
    const weak = buildOverlapMap([{ id: 'cell:A', stage: 'claimed', cell: 'A', files: [HOT], evidence: [{ source: 'claim', atMs: at }] }, node(9, 'pr-opened', [HOT], at)], POLICY, LIVE, at);
    expect([weak.edges.map(e => e.level).join(','), fileHeat(weak, HS.levels).size]).toEqual(['weak', 0]);
    const u = universe();
    for (let d = 0; d < 2; d++) { const t = T0 + d * DAY; u.setMap(mapOf(set(501 + 2 * d, 'medium', [HOT], t), t)); hotSplitTick(u.io, HS, new Date(t)); }
    expect(u.cells.length).toBe(0);
  });

  test('live io: the ledger file round-trips · no release in play → the cell write fails, no registered row', () => {
    const root = mkdtempSync(join(tmpdir(), 'hot-split-'));
    try {
      const seeded: HotSplitRow[] = [0, 1, 2].map(d => ({ kind: 'heat', at: new Date(T0 + d * DAY).toISOString(), file: HOT, weight: 2.43, pairs: [`#${601 + 2 * d} × #${602 + 2 * d}`] }));
      const io = liveHotSplitIo({ stateRoot: root, version: null, map: { at: '', nodes: [], edges: [], suspects: [], ended: [] } });
      for (const r of seeded) io.append(r);
      expect(readHotSplitRows(root)).toEqual(seeded);
      const r = hotSplitTick({ ...io, log: () => {} }, HS, new Date(T0 + 3 * DAY));
      expect(r.map(x => [x.event, x.reason])).toEqual([['write-failed', 'no release in play']]);
      expect(readHotSplitRows(root).filter(x => x.kind === 'registered').length).toBe(0);
      const bad = liveHotSplitIo({ stateRoot: root, version: null, map: new Error('map unreadable') });
      expect(hotSplitTick({ ...bad, log: () => {} }, HS, new Date(T0 + 3 * DAY)).map(x => x.event)).toEqual(['judge-failed']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});


test('ELAN design separates world guide and resident contracts into linked responsibility documents', () => {
  const root = readFileSync('docs/conductor/ELAN.md', 'utf8');
  const world = readFileSync('docs/conductor/ELAN-WORLD-GUIDE.md', 'utf8');
  const contracts = readFileSync('docs/conductor/ELAN-RESIDENT-CONTRACTS.md', 'utf8');
  expect(root).toContain('(ELAN-WORLD-GUIDE.md)');
  expect(root).toContain('(ELAN-RESIDENT-CONTRACTS.md)');
  expect(world).toContain('### 0b. 세계 안내');
  expect(contracts).toContain('### 0i. 상주 엘란 기관 계약');
  expect(contracts).toContain('### 0j. 엘란 지능 계약');
});


describe('HOT-FILE-SPLIT-SUPERVISORS-EAF8ED', () => {
  test('the live ledger registers the supervisor file with the structural completion every hot-split cell now uses', () => {
    const root = mkdtempSync(join(tmpdir(), 'hot-split-supervisors-'));
    try {
      const policy = loadOverlapPolicy().hotFileSplit;
      const file = 'src/ux-sim/worlds/expect/supervisors.json';
      const cells: HotSplitCell[] = [];
      const io = liveHotSplitIo({ stateRoot: root, version: null, map: { at: '', nodes: [], edges: [], suspects: [], ended: [] } });
      for (const target of [file, HOT]) {
        for (const day of [0, 1, 2]) {
          io.append({ kind: 'heat', at: new Date(T0 + day * DAY).toISOString(), file: target, weight: 2, pairs: ['#1 × #2', '#3 × #4'] });
        }
      }
      const receipts = hotSplitTick({ ...io, addCell: cell => cells.push(cell), log: () => {} }, policy, new Date(T0 + 3 * DAY));
      expect(receipts.map(receipt => receipt.event)).toEqual(['registered', 'registered']);
      expect(cells.find(cell => cell.id === 'HOT-FILE-SPLIT-SUPERVISORS-EAF8ED')?.doneCriterion).toContain('구조 영수');
      expect(cells.find(cell => cell.id === hotSplitCellId(HOT))?.doneCriterion).toContain('구조 영수');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('split supervisor expectations resolve through the default table with their original metadata', async () => {
    const worlds = join(import.meta.dir, '../../ux-sim/worlds');
    const main = await Bun.file(join(worlds, 'expect/supervisors.json')).json();
    const table = readSimWorldExpectTable(join(worlds, 'sim-world-expect.json'));
    expect(main.entries).not.toHaveProperty('supervisors/COS-V4-E1');
    expect(main.entries).not.toHaveProperty('supervisors/GATE-DESK-E1');
    expect(table.entries['supervisors/COS-V4-E1']).toMatchObject({
      expect: 'green',
      greenSince: '2026-12-02 COS-MAIL-TICK-V4 (LOOP-AGENT-V4-FANOUT · this PR)',
    });
    expect(table.entries['supervisors/GATE-DESK-E1']).toMatchObject({
      expect: 'green',
      greenSince: '2026-12-01 GATE-DESK 2a (LOOP-AGENT-V4-FANOUT · this PR)',
    });
  });
});

// HOT-FILE-SPLIT-SUPPLY-SIM-TEST-02CEE8 — the done criterion's structure receipt (line counts · reference graph · cycles 0):
// synthetic modules first (a clean split · a cycle · one module), then the real split of src/kit/review-mix/supply.sim.test.ts.
describe('HOT-FILE-SPLIT structure receipt', () => {
  const RP = loadSplitReceiptPolicy();
  const mod = (path: string, imports: string[], body = 1) => ({ path, text: [...imports.map(i => `import { x } from '${i}';`), ...Array.from({ length: body }, () => 'x;')].join('\n') });
  test('the policy is read from policy.yaml (split_receipt.min_modules) · a missing value throws', () => {
    expect(RP.minModules).toBe(2); // 출처: src/kit/feature-overlap/policy.yaml split_receipt.min_modules
    expect(() => parseSplitReceiptPolicy('schema: feature-overlap-policy/1\n')).toThrow(/split_receipt\.min_modules/);
  });
  test('a clean split: lines per module · local edges only · cycles 0 → ok', () => {
    const r = splitStructureReceipt([mod('a/x.test.ts', ['./y.js', 'bun:test'], 3), mod('a/y.ts', ['../z.js'], 2), mod('a/w.test.ts', ['./y.js'])], RP);
    expect(r.ok).toBe(true);
    expect(r.modules.map(m => m.lines)).toEqual([5, 3, 2]);
    expect(r.edges).toEqual([['a/x.test.ts', 'a/y.ts'], ['a/w.test.ts', 'a/y.ts']]);
    expect(r.cycles).toEqual([]);
    expect(r.line).toContain('순환 0');
  });
  test('a cycle between modules → not ok · the cycle is named', () => {
    const r = splitStructureReceipt([mod('a/x.ts', ['./y.js']), mod('a/y.ts', ['./x.js'])], RP);
    expect(r.ok).toBe(false);
    expect(r.cycles).toEqual([['a/x.ts', 'a/y.ts']]);
  });
  test('one module is not a split → not ok', () => {
    const r = splitStructureReceipt([mod('a/x.ts', [])], RP);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain('모듈 1');
  });
  test('the live doctor split retains its responsibilities and has a cycle-free reference receipt', () => {
    const root = join(import.meta.dir, '../../..');
    const dir = 'src/kit/bottleneck-doctor';
    // The split's reference graph, including the shared doctor types and judge module.
    const paths = ['live.ts', 'live-brain.ts', 'live-policy.ts', 'judge-kpi.ts', 'index.ts'].map(p => `${dir}/${p}`);
    const mods = paths.map(path => ({ path, text: readFileSync(join(root, path), 'utf8') }));
    const receipt = splitStructureReceipt(mods, RP);
    const live = `${dir}/live.ts`, brainPath = `${dir}/live-brain.ts`, policyPath = `${dir}/live-policy.ts`;
    expect(brain).toBe(splitBrain);
    expect(loadDoctor).toBe(splitLoadDoctor);
    expect(mods.find(m => m.path === brainPath)?.text).toMatch(/export\s+async\s+function\s+brain\s*\(/);
    expect(mods.find(m => m.path === policyPath)?.text).toMatch(/export\s+function\s+loadDoctor\s*\(/);
    expect(receipt.edges).toContainEqual([live, brainPath]);
    expect(receipt.edges).toContainEqual([live, policyPath]);
    expect(receipt.modules.every(m => m.lines > 0)).toBe(true);
    expect(receipt.cycles).toEqual([]);
    expect(receipt.ok).toBe(true);
    console.log('live doctor structure receipt:', JSON.stringify(receipt));
  });
  test('the real split of src/kit/review-mix/supply.sim.test.ts: ≥ 2 modules · cycles 0', () => {
    const paths = ['src/kit/review-mix/supply.sim.test.ts', 'src/kit/review-mix/supply-agy.sim.test.ts', 'src/kit/review-mix/supply-identity.sim.test.ts', 'test/fixtures/review-mix-supply-sim-fixtures.ts'];
    const root = join(import.meta.dir, '../../..');
    const r = splitStructureReceipt(paths.map(p => ({ path: p, text: readFileSync(join(root, p), 'utf8') })), RP);
    expect(r.ok).toBe(true);
    expect(r.cycles).toEqual([]);
    // every test file leans on the shared fixture · nothing points back at a test file
    for (const p of paths.slice(0, 3)) expect(r.edges).toContainEqual([p, paths[3]]);
    expect(r.edges.some(([, to]) => to.endsWith('.test.ts'))).toBe(false);
  });
});

describe('hot-split — a long ledger', () => {
  // HOT-SPLIT-READS-ONCE (12-23): 140,000 rows took 51 s, because every file walked every row, and one row carried 13,425 pairs.
  test('the rows are read once per call, however many files they name', () => {
    let reads = 0;
    const rows: HotSplitRow[] = [];
    for (let f = 0; f < 50; f++) for (let d = 0; d < 3; d++) {
      const row = { kind: 'heat' as const, at: new Date(T0 + d * DAY).toISOString(), weight: 1, pairs: ['#1 × #2', '#3 × #4'], get file() { reads++; return `src/f${f}.ts`; } };
      rows.push(row);
    }
    const found = hotSplitCandidates(rows, HS, T0 + 3 * DAY);
    expect(found.map(c => [c.file, c.heat.weight, c.heat.days])).toEqual([['src/f0.ts', 3, 3], ['src/f1.ts', 3, 3]]);
    expect(reads).toBe(300); // 150 rows: once to sort them by file, once inside their own file. Before the fix: 50 files x 150 rows
  });
  test('a heat row keeps a bounded number of pairs, and the bounded row still counts as already written', () => {
    const map = mapOf([...set(1, 'medium', [HOT], T0), ...set(3, 'medium', [HOT], T0)], T0); // 4 PRs on one file = 6 pairs
    const policy = { ...HS, maxPairs: 2 };
    const first = heatRows([], map, policy, new Date(T0));
    expect(first.map(r => (r.kind === 'heat' ? r.pairs : []))).toEqual([['#1 × #2', '#1 × #3']]);
    expect(heatRows(first, map, policy, new Date(T0 + HOUR))).toEqual([]);
  });
});
