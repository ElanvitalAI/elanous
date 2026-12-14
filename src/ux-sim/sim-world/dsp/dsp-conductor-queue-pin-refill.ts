// dsp/DSP-CONDUCTOR-QUEUE-PIN-REFILL — DSP refills the fleet conductor queue with pinned goals (kit/supply-refill).
// Real entry: runSupplyRefill (the same function the DSP tick node `dsp.supply-refill` runs) over a test-universe state root.
// Stand-ins only at the outer edges: the clock · the board · the open-PR list · `git` against origin/main (tree · grep · log).
// Steps: C1 queue 2 ⊕ 10 yellow cells (6 with paths · 4 without) → one tick fills the queue to the line with pinned path cells ·
//        E1-PATHLESS pathless cells go through the pin node (grep → medium/high → goal · nothing found → low · stays out) ·
//        E1-ABOVE queue at the line → 0 injected · S2 landed-on-main / open-PR cells excluded · S3 one goal per file group ·
//        OLD the supply watermark (the path before this organ) grounds 0 of the pathless cells on origin/main ·
//        T1-TESTFILE a test-less pin → the goal carries a test (existing sibling or a newFiles candidate) and passes the launch door's
//        test-file lint · OLD-TESTFILE the goal without those lines (the code before) is refused by that lint · T2-LINT-REFUSED a goal
//        the lint would refuse (no sibling · candidate off) is never injected and the reason is in the tick result (ledger row) ·
//        L1-LADDER high/medium 0 · low line+2 → the ladder: a (fake) brain promotes some to medium (checked on origin/main) · a
//        refused/unanswered promotion → low pin with the expansion brief (≤ low cap) → queue ≥ line · grade ⊕ reason in the ledger ·
//        L2-LOW-CAP no brain answer at all → low-brief only up to the policy cap · OLD-LADDER the code before (ladder off) = exhausted 0 ·
//        L3-NO-GLM a GLM authoring route in the ladder policy is refused by the loader.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { contractFromDocument, missingContractBlocks } from '../../../kit/goal-contract/index.js';
import { testFileGap } from '../../../kit/goal-contract/test-file-gap.js';
import { authorPin, buildRefillGoal, loadRefillPolicy, pinTests, refillTick, type PinRepo } from '../../../kit/supply-refill/index.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { selectGoalsAcrossBoards } from '../../../kit/supply-watermark/index.js';
import { refillHome, runSupplyRefill, supplyLine } from '../../../kit/supply-refill/live.js';
import type { SimWorldScenario } from '../types.js';

const VERSION = 'sim-board';
const NOW = new Date('2026-12-11T09:00:00Z');

const cell = (id: string, priority: 'P0' | 'P1', body: string): ChecklistItem => ({
  id, title: `${id} 제목`, status: 'yellow', priority, owner: 'OP', dispatchKind: 'code', body,
  doneCriterion: `${id} 완료 관찰`, updatedAt: '', updatedBy: 'BRD',
});

/** origin/main as the scene sees it — path → content (git ls-tree · git grep read this). */
const MAIN: Record<string, string> = {
  'src/kit/alpha/a1.ts': 'export const a1 = 1;', 'src/kit/alpha/a2.ts': 'export const a2 = 2;', 'src/kit/alpha/a3.ts': 'export const a3 = 3;',
  'src/kit/alpha/a4.ts': 'export const a4 = 4;', 'src/kit/alpha/a5.ts': 'export const a5 = 5;', 'src/kit/alpha/a6.ts': 'export const a6 = 6;',
  'src/kit/beta/route-picker.ts': 'export function pickRouteForCell() {}',
  'src/kit/beta/route-picker.test.ts': 'test("picks", () => {});',
  'src/kit/gamma/lease-keeper.ts': 'export function renewWorkerLease() {}',
  'src/kit/shared/common.ts': 'export const common = 0;',
  'src/kit/delta/d1.ts': 'export const d1 = 1;',
  'src/kit/epsilon/e1.ts': 'export const e1 = 1;',
  'src/kit/epsilon/e1.sim.test.ts': 'test("e1 scene", () => {});',
  // the ladder's low pool — one rare identifier per file (grep score 3 < medium 4 · no cell-id word in the path) → low pins
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`src/kit/qpool/k${i + 1}.ts`, `export function qpoolThrottleK${i + 1}() {}`])),
};

/** low pool cells: «LQCELL-K<n>» whose body names only the identifier in src/kit/qpool/k<n>.ts */
const lowCell = (n: number): ChecklistItem => cell(`LQCELL-K${n}`, 'P1', `qpoolThrottleK${n} 이 창을 놓친다`);

interface Run { queueBefore: number; queueAfter: number; injected: string[]; goals: Record<string, string>; lines: string[]; status: string; skipped: Record<string, number>;
  pins: Record<string, { confidence: string; files: string[]; ladder?: string; ladderWhy?: string; promotion?: { ok: boolean } }>; ladder: { promoted: string[]; lowBrief: string[]; out: Record<string, string> }; ledger: string[] }

interface TickOpts {
  queue: number; idle: number; mainLog?: string | null; openPrTitles?: string[] | null;
  /** a pin store left by an earlier tick (cell → files · confidence) */
  seedPins?: Record<string, { files: string[]; confidence: string; textHash?: string; lintRefusedAt?: string }>;
  /** the cell ledger write throws (board store down) */
  bodyWriteFails?: boolean;
  /** another writer adds this many verified rows while the tick reads the board (before the lock) */
  concurrentRows?: number;
  repairs?: number;
  concurrentRepairs?: number;
  /** … and the other writer's row pins these files */
  concurrentFiles?: string[];
  /** keep the conductor ledger and pin store of an earlier tick in the same root */
  keep?: boolean;
  /** the ladder's brain (route · prompt → text · null = no answer) · absent = rung (a) off */
  brain?: (route: string, prompt: string) => string | null;
}

async function tick(root: string, cells: readonly ChecklistItem[], o: TickOpts): Promise<Run> {
  const pipeline = loadPipelineCheckPolicy();
  const conductor = join(root, 'loop-agents', 'fleet-conductor');
  mkdirSync(conductor, { recursive: true });
  mkdirSync(join(root, pipeline.run.stateDir), { recursive: true });
  if (!o.keep) {
    const goals: Record<string, { status: string }> = {};
    for (let i = 0; i < o.queue; i++) goals[`PRE-${i}`] = { status: 'verified' };
    for (let i = 0; i < (o.repairs ?? 0); i++) goals[`LAND-REPAIR-${i}`] = { status: 'verified', kind: 'land-repair' } as { status: string };
    writeFileSync(join(conductor, 'ledger.json'), JSON.stringify({ goals }));
  }
  if (o.seedPins) {
    mkdirSync(refillHome(root), { recursive: true });
    writeFileSync(join(refillHome(root), 'pins.json'), JSON.stringify(Object.fromEntries(Object.entries(o.seedPins).map(([cell, p]) =>
      [cell, { cell, files: p.files, confidence: p.confidence, missing: [], why: 'earlier tick', textHash: p.textHash, ...(p.lintRefusedAt ? { lintRefusedAt: p.lintRefusedAt } : {}), at: new Date(NOW.getTime() - 60_000).toISOString() }]))));
  }
  writeFileSync(join(root, pipeline.run.stateDir, 'last.json'), JSON.stringify({ facts: {
    at: NOW.toISOString(), measures: { conductor_queue: o.queue }, idleHosts: Array.from({ length: o.idle }, (_, i) => `synthetic-idle-${i}`),
  } }));
  const lines: string[] = [];
  const { result } = await runSupplyRefill(root, {
    now: () => NOW,
    boards: () => {
      if (o.concurrentRows || o.concurrentRepairs) {
        const l = JSON.parse(readFileSync(join(conductor, 'ledger.json'), 'utf8')) as { goals: Record<string, { status: string }> };
        for (let i = 0; i < (o.concurrentRows ?? 0); i++) l.goals[`OTHER-WRITER-${i}`] = { status: 'verified', ...(o.concurrentFiles ? { files: o.concurrentFiles } : {}) } as { status: string };
        for (let i = 0; i < (o.concurrentRepairs ?? 0); i++) l.goals[`LAND-REPAIR-CONCURRENT-${i}`] = { status: 'verified', kind: 'land-repair' } as { status: string };
        writeFileSync(join(conductor, 'ledger.json'), JSON.stringify(l));
      }
      return [{ version: VERSION, items: cells }];
    },
    openPrs: () => o.openPrTitles === null ? null : (o.openPrTitles ?? []).map((title, i) => ({ number: i + 1, title, state: 'OPEN' })),
    git: args => {
      if (args[0] === 'ls-tree') return Object.keys(MAIN).join('\n');
      if (args[0] === 'log') return o.mainLog === null ? null : o.mainLog ?? '';
      if (args[0] === 'grep') {
        const terms = args.flatMap((a, i) => args[i - 1] === '-e' ? [a] : []);
        return Object.entries(MAIN).flatMap(([p, text]) => terms.filter(t => text.includes(t)).map(t => `origin/main:${p}:${t}`)).join('\n');
      }
      return null;
    },
    setCellBody: (_v, id, body) => { if (o.bodyWriteFails) throw new Error('board store down'); lines.push(`${id}|${body.split('\n')[0]}`); },
    hotFiles: () => [],
    ...(o.brain ? { brain: async (route: string, prompt: string) => o.brain!(route, prompt) } : {}),
  });
  const after = JSON.parse(readFileSync(join(conductor, 'ledger.json'), 'utf8')) as { goals: Record<string, { status: string; goal?: string }> };
  const pinsPath = join(refillHome(root), 'pins.json');
  const pins = (existsSync(pinsPath) ? JSON.parse(readFileSync(pinsPath, 'utf8')) : {}) as Run['pins'];
  return {
    queueBefore: o.queue, queueAfter: Object.values(after.goals).filter(g => g.status === 'verified').length,
    injected: [...result.injected], goals: Object.fromEntries(Object.entries(after.goals).filter(([, g]) => g.goal).map(([id, g]) => [id, g.goal!])),
    lines, status: result.status, skipped: { ...result.skipped }, pins,
    ladder: { promoted: [...(result.ladder?.promoted ?? [])], lowBrief: [...(result.ladder?.lowBrief ?? [])], out: { ...(result.ladder?.out ?? {}) } },
    ledger: existsSync(join(refillHome(root), 'ledger.jsonl')) ? readFileSync(join(refillHome(root), 'ledger.jsonl'), 'utf8').trim().split('\n') : [],
  };
}

/** every injected goal: a parseable, complete ## CONTRACT ⊕ its pin files on the «바꿀 파일» line ⊕ no unpinned path quoted as existing */
function goalShapeDiff(run: Run): string | null {
  for (const id of run.injected) {
    const doc = run.goals[id] ?? '';
    const c = contractFromDocument(doc);
    if (!('value' in c) || missingContractBlocks(c.value).length) return `${id}: ## CONTRACT missing or incomplete`;
    const pin = run.pins[id];
    if (!pin?.files.length || !pin.files.every(f => doc.includes(f))) return `${id}: pin files not in the goal`;
    // the launch door's lint (eln fleet batch «goal lint (test-file)») — every injected goal passes it
    const gap = testFileGap(doc, pin.files);
    if (gap) return `${id}: goal lint (test-file): ${gap}`;
  }
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DSP-CONDUCTOR-QUEUE-PIN-REFILL',
  title: 'DSP refills the conductor queue to the supply line with pinned goals (pin node for pathless cells)',
  async run(ctx) {
    const line = supplyLine(loadPipelineCheckPolicy());
    if (line === null || line < 3) return { ok: false, diff: `pipeline-check supply line unreadable or too small for this scene: ${line}` };
    const pathCells = [1, 2, 3, 4, 5, 6].map(i => cell(`PATH-CELL-${i}`, 'P0', `대상 경로: src/kit/alpha/a${i}.ts\n작은 수리`));
    const pathless = [
      cell('ROUTE-PICK-CELL', 'P1', 'pickRouteForCell 이 칸 성격을 안 본다 · 새 파일 src/kit/beta/route-table.ts 도 필요'),
      cell('LEASE-RENEW-CELL', 'P1', 'renewWorkerLease 가 만료를 놓친다'),
      cell('GHOST-PATH-CELL', 'P1', '본문 경로 src/kit/ghost/missing.ts 는 main 에 없다'),
      cell('VAGUE-CELL', 'P1', '어딘가 느리다'),
    ];

    ctx.recorder.step('REPAIR-QUEUE');
    const repairs = await tick(join(ctx.universeRoot, 'REPAIR-QUEUE'), pathCells, { queue: 2, idle: 3, repairs: 8 });
    const expectedFeatures = Math.min(line - 2, pathCells.length);
    if (repairs.injected.length !== expectedFeatures || repairs.queueAfter !== 10 + expectedFeatures)
      return { ok: false, diff: `2 features + 8 repairs: expected ${expectedFeatures} injections with all existing rows preserved: ${JSON.stringify(repairs)}` };
    ctx.recorder.step('REPAIR-LOCK-RACE');
    const repairRace = await tick(join(ctx.universeRoot, 'REPAIR-LOCK-RACE'), pathCells, { queue: 0, idle: 3, concurrentRepairs: 15 });
    if (repairRace.injected.length === 0) return { ok: false, diff: `concurrent repairs blocked locked refill: ${JSON.stringify(repairRace)}` };

    // C1 — queue 2 · idle 3 · 10 cells (6 with paths · 4 without) → one tick → queue ≥ line, path cells first, every goal pinned + CONTRACT
    ctx.recorder.step('C1');
    // the start queue sits 4 under the line (as at line 6 · queue 2): the six path cells alone fill it · the line is the live policy value
    const c1Start = Math.max(2, line - 4);
    const c1 = await tick(join(ctx.universeRoot, 'C1'), [...pathCells, ...pathless], { queue: c1Start, idle: 3 });
    ctx.recorder.event('supply.refill', { step: 'C1', status: c1.status, injected: c1.injected, queue: c1.queueAfter });
    const pathInjected = c1.injected.filter(id => id.startsWith('PATH-CELL-')).length;
    if (c1.queueAfter < line || pathInjected < Math.min(4, line - c1Start) || c1.status !== 'filled') return { ok: false, diff: `C1: ${JSON.stringify({ status: c1.status, queue: c1.queueAfter, injected: c1.injected })}` };
    const c1shape = goalShapeDiff(c1);
    if (c1shape) return { ok: false, diff: `C1: ${c1shape}` };
    if (c1.lines.length !== 0) return { ok: false, diff: `C1: cells that already name their paths got a second «대상 경로» line: ${c1.lines.join(' ; ')}` };

    // E1-PATHLESS — only pathless cells · queue 0 → the pin node: grep hits → goals with the pin · nothing found → low (not injected) ·
    // a path the body names that is not on origin/main is never on the «바꿀 파일» line (newFiles candidate line instead)
    ctx.recorder.step('E1-PATHLESS');
    const e1 = await tick(join(ctx.universeRoot, 'E1-PATHLESS'), pathless, { queue: 0, idle: 3 });
    ctx.recorder.event('supply.refill', { step: 'E1-PATHLESS', status: e1.status, injected: e1.injected, pins: e1.pins });
    const want = ['LEASE-RENEW-CELL', 'ROUTE-PICK-CELL'];
    if (JSON.stringify([...e1.injected].sort()) !== JSON.stringify(want)) return { ok: false, diff: `E1-PATHLESS injected ${JSON.stringify(e1.injected)} ≠ ${JSON.stringify(want)}` };
    if (e1.pins['GHOST-PATH-CELL']?.confidence !== 'low' || e1.pins['VAGUE-CELL']?.confidence !== 'low') return { ok: false, diff: `E1-PATHLESS low pins not recorded: ${JSON.stringify(e1.pins)}` };
    const e1shape = goalShapeDiff(e1);
    if (e1shape) return { ok: false, diff: `E1-PATHLESS: ${e1shape}` };
    const route = e1.goals['ROUTE-PICK-CELL'] ?? '';
    const filesLine = route.split('\n').slice(route.split('\n').findIndex(l => l.startsWith('## 바꿀 파일')) + 2)[0] ?? '';
    if (filesLine !== 'src/kit/beta/route-picker.ts' || !route.includes('newFiles(신설 후보') || !route.includes('src/kit/beta/route-table.ts'))
      return { ok: false, diff: `E1-PATHLESS: missing path handling — files line «${filesLine}»` };
    if (!e1.lines.some(l => l === 'ROUTE-PICK-CELL|대상 경로: src/kit/beta/route-picker.ts')) return { ok: false, diff: `E1-PATHLESS: cell ledger line not written: ${e1.lines.join(' ; ')}` };

    // E1-ABOVE — queue already at the line → refill 0
    ctx.recorder.step('E1-ABOVE');
    const above = await tick(join(ctx.universeRoot, 'E1-ABOVE'), [...pathCells, ...pathless], { queue: line, idle: 3 });
    if (above.injected.length !== 0 || above.status !== 'above-line') return { ok: false, diff: `E1-ABOVE: ${above.status} injected ${above.injected.length}` };

    // S2 — a cell landed on main inside the window and a cell with an open PR are excluded
    ctx.recorder.step('S2');
    const s2 = await tick(join(ctx.universeRoot, 'S2'), pathCells.slice(0, 3), {
      queue: 0, idle: 3, mainLog: '[OP] fix(alpha): one (PATH-CELL-1) (#1)\n', openPrTitles: ['[OP] feat(alpha): two (PATH-CELL-2)'],
    });
    if (JSON.stringify(s2.injected) !== '["PATH-CELL-3"]' || s2.skipped['landed-on-main'] !== 1 || s2.skipped['open-pr'] !== 1)
      return { ok: false, diff: `S2: ${JSON.stringify({ injected: s2.injected, skipped: s2.skipped })}` };

    // S3 — two cells on the same file → one goal (the first) · the other file group still gets its goal
    ctx.recorder.step('S3');
    const s3 = await tick(join(ctx.universeRoot, 'S3'), [
      cell('SAME-FILE-A', 'P0', '대상 경로: src/kit/shared/common.ts'), cell('SAME-FILE-B', 'P0', '대상 경로: src/kit/shared/common.ts'),
      cell('OTHER-FILE-C', 'P0', '대상 경로: src/kit/delta/d1.ts'),
    ], { queue: 0, idle: 3 });
    if (JSON.stringify(s3.injected) !== '["SAME-FILE-A","OTHER-FILE-C"]' || s3.skipped['same-files'] !== 1)
      return { ok: false, diff: `S3: ${JSON.stringify({ injected: s3.injected, skipped: s3.skipped })}` };

    // R1-BLIND — an unreadable open-PR list or main log → unknown · nothing injected (never «no open PR» / «nothing landed»)
    ctx.recorder.step('R1-BLIND');
    for (const [name, o] of [['prs', { openPrTitles: null }], ['log', { mainLog: null }]] as const) {
      const r = await tick(join(ctx.universeRoot, `R1-${name}`), pathCells, { queue: 0, idle: 3, ...o });
      if (r.status !== 'unknown' || r.injected.length) return { ok: false, diff: `R1-BLIND ${name}: ${r.status} injected ${r.injected.length}` };
    }

    // R2-STALE-PIN — a pin stored by an earlier tick is never reused: the pin is re-authored from the current origin/main
    ctx.recorder.step('R2-STALE-PIN');
    const r2 = await tick(join(ctx.universeRoot, 'R2'), [pathless[1]!], { queue: 0, idle: 3, seedPins: { 'LEASE-RENEW-CELL': { files: ['src/kit/gamma/removed.ts'], confidence: 'high' } } });
    if (JSON.stringify(r2.pins['LEASE-RENEW-CELL']?.files) !== '["src/kit/gamma/lease-keeper.ts"]' || (r2.goals['LEASE-RENEW-CELL'] ?? '').includes('removed.ts'))
      return { ok: false, diff: `R2-STALE-PIN: ${JSON.stringify(r2.pins)}` };

    // R2b-REWORDED — an earlier pin whose files are still on main is not reused either (cell text · file contents may have moved)
    const r2b = await tick(join(ctx.universeRoot, 'R2b'), [pathless[1]!], { queue: 0, idle: 3, seedPins: { 'LEASE-RENEW-CELL': { files: ['src/kit/delta/d1.ts'], confidence: 'high', textHash: 'older-text' } } });
    if (JSON.stringify(r2b.pins['LEASE-RENEW-CELL']?.files) !== '["src/kit/gamma/lease-keeper.ts"]') return { ok: false, diff: `R2b-REWORDED: ${JSON.stringify(r2b.pins)}` };

    // R3b-FILE-CLASH — another writer's live row already pins a file → the lock skips the clashing goal, the next file group goes in
    const r3b = await tick(join(ctx.universeRoot, 'R3b'), pathCells.slice(0, 2), { queue: 0, idle: 3, concurrentRows: 1, concurrentFiles: ['src/kit/alpha/a1.ts'] });
    if (JSON.stringify(r3b.injected) !== '["PATH-CELL-2"]') return { ok: false, diff: `R3b-FILE-CLASH: ${JSON.stringify(r3b.injected)}` };

    // R3-CONCURRENT — another writer fills the queue between the reading and the lock → the lock re-count stops at the line
    ctx.recorder.step('R3-CONCURRENT');
    const r3 = await tick(join(ctx.universeRoot, 'R3'), pathCells, { queue: 0, idle: 3, concurrentRows: line - 1 });
    if (r3.injected.length !== 1 || r3.queueAfter !== line) return { ok: false, diff: `R3-CONCURRENT: injected ${r3.injected.length} queue ${r3.queueAfter}` };

    // R4-LINE-RETRY — the cell line write fails → pending in the pin store → the next tick writes it (the cell is in the queue by then)
    ctx.recorder.step('R4-LINE-RETRY');
    const r4root = join(ctx.universeRoot, 'R4');
    const r4a = await tick(r4root, [pathless[0]!], { queue: 0, idle: 3, bodyWriteFails: true });
    const r4gone = await tick(r4root, [], { queue: line, idle: 3, keep: true });   // the cell missing from one board read → stays pending
    const r4b = await tick(r4root, [pathless[0]!], { queue: line, idle: 3, keep: true });
    if (r4gone.lines.length) return { ok: false, diff: `R4-LINE-RETRY: wrote with the cell absent: ${r4gone.lines.join(';')}` };
    if (JSON.stringify(r4a.injected) !== '["ROUTE-PICK-CELL"]' || !r4b.lines.includes('ROUTE-PICK-CELL|대상 경로: src/kit/beta/route-picker.ts'))
      return { ok: false, diff: `R4-LINE-RETRY: first ${JSON.stringify(r4a.injected)} retry lines ${JSON.stringify(r4b.lines)}` };

    // R5-OLD-LINE — a first «대상 경로:» line naming files not on main is replaced by the pin (cell and goal hand over the same files) ·
    // a cell naming only an unusable (test) path still has its identifiers grepped
    ctx.recorder.step('R5-OLD-LINE');
    const r5 = await tick(join(ctx.universeRoot, 'R5'), [
      cell('LEASE-OLD-LINE', 'P0', '대상 경로: src/kit/ghost/old.ts\nrenewWorkerLease 가 만료를 놓친다'),
      cell('ROUTE-TEST-PATH', 'P0', 'src/kit/beta/route-picker.test.ts 만 적혀 있지만 pickRouteForCell 이 원인'),
    ], { queue: 0, idle: 3 });
    if (!r5.lines.includes('LEASE-OLD-LINE|대상 경로: src/kit/gamma/lease-keeper.ts') || JSON.stringify(r5.pins['ROUTE-TEST-PATH']?.files) !== '["src/kit/beta/route-picker.ts"]')
      return { ok: false, diff: `R5-OLD-LINE: lines ${JSON.stringify(r5.lines)} pins ${JSON.stringify(r5.pins)}` };

    // OLD — the path before this organ (the supply watermark selector) pins nothing from main: it takes only cells whose text names
    // a path, here both paths absent from origin/main (→ goal-elaboration-ungrounded-path at launch) · the grep-only cell never
    ctx.recorder.step('OLD');
    const old = selectGoalsAcrossBoards([{ version: VERSION, items: pathless }], [], () => false, line);
    const grounded = old.filter(g => g.files.some(f => f in MAIN)).length;
    if (grounded !== 0 || old.some(g => g.cell === 'LEASE-RENEW-CELL')) return { ok: false, diff: `OLD: the watermark selector grounded ${grounded} pathless cells` };

    // T1-TESTFILE — pins with no *.test.*: a1.ts (no sibling) → newFiles «src/kit/alpha/path-cell-1.test.ts» · e1.ts → its existing
    // e1.sim.test.ts · route-picker.ts → route-picker.test.ts · each goal passes the launch door's test-file lint
    ctx.recorder.step('T1-TESTFILE');
    const t1 = await tick(join(ctx.universeRoot, 'T1'), [pathCells[0]!, cell('EPS-CELL', 'P0', '대상 경로: src/kit/epsilon/e1.ts'), pathless[0]!], { queue: 0, idle: 3 });
    ctx.recorder.event('supply.refill', { step: 'T1-TESTFILE', status: t1.status, injected: t1.injected });
    const t1want: Record<string, string> = {
      'PATH-CELL-1': 'newFiles(시험 신설 후보 · 바꿀 파일 옆에 시험이 없다 · RED→GREEN 을 여기에): src/kit/alpha/path-cell-1.test.ts',
      'EPS-CELL': '시험 파일(origin/main 실재 · 바꿀 파일 옆 · 같이 고친다): src/kit/epsilon/e1.sim.test.ts',
      'ROUTE-PICK-CELL': '시험 파일(origin/main 실재 · 바꿀 파일 옆 · 같이 고친다): src/kit/beta/route-picker.test.ts',
    };
    for (const [id, lineWant] of Object.entries(t1want)) {
      const doc = t1.goals[id] ?? '';
      if (!t1.injected.includes(id) || !doc.split('\n').includes(lineWant)) return { ok: false, diff: `T1-TESTFILE ${id}: injected ${JSON.stringify(t1.injected)} · test line missing` };
    }
    const t1shape = goalShapeDiff(t1);
    if (t1shape) return { ok: false, diff: `T1-TESTFILE: ${t1shape}` };
    if (t1.lines.some(l => l.includes('.test.'))) return { ok: false, diff: `T1-TESTFILE: a test file leaked into the cell «대상 경로» line: ${t1.lines.join(' ; ')}` };

    // OLD-TESTFILE — the same pin, goal authored the way the code did before (no test lines) → the launch door's lint refuses it
    ctx.recorder.step('OLD-TESTFILE');
    const policy = loadRefillPolicy();
    const tree = new Set(Object.keys(MAIN));
    const repo: PinRepo = { tree, grepMany: () => new Map() };
    const oldGoal = buildRefillGoal(pathCells[0]!, VERSION, authorPin(pathCells[0]!, repo, policy, new Set()), policy);
    const oldGap = testFileGap(oldGoal.goal, oldGoal.files);
    if (!oldGap?.includes('declares no *.test.* file')) return { ok: false, diff: `OLD-TESTFILE: the pre-fix goal shape passed the test-file lint (${oldGap})` };

    // T2-LINT-REFUSED — no sibling test and the candidate turned off in policy → the authoring lint refuses the goal: never injected,
    // the cell and the finding are in the result (the ledger row) · the other cell (sibling on main) still goes in
    ctx.recorder.step('T2-LINT-REFUSED');
    const off = { ...policy, require_idle_host: false, goal: { ...policy.goal, test_file: { ...policy.goal.test_file, new_candidate_suffix: '' } } };
    const injectedRows: string[][] = [];
    const t2 = refillTick({ queue: 0, need: line, idleHosts: 1 }, off, {
      boards: () => [{ version: VERSION, items: [pathCells[0]!, cell('EPS-CELL', 'P0', '대상 경로: src/kit/epsilon/e1.ts')] }],
      exclusions: () => ({ mainLog: '', openPrCells: new Set(), conductorLive: new Set(), recentlyInjected: new Set() }),
      repo: () => repo, hot: () => new Set(), clock: () => 0,
      inject: goals => { injectedRows.push(goals.map(g => g.id)); return { ok: true, injected: goals.map(g => g.id) }; },
      recordPins: () => {}, ledgerLine: () => {},
    });
    ctx.recorder.event('supply.refill', { step: 'T2-LINT-REFUSED', status: t2.status, injected: t2.injected, lintRefused: t2.lintRefused });
    if (JSON.stringify(injectedRows) !== '[["EPS-CELL"]]' || JSON.stringify(t2.injected) !== '["EPS-CELL"]' || t2.skipped['goal-lint'] !== 1 || !t2.lintRefused?.['PATH-CELL-1']?.includes('declares no *.test.* file'))
      return { ok: false, diff: `T2-LINT-REFUSED: ${JSON.stringify({ rows: injectedRows, injected: t2.injected, skipped: t2.skipped, lintRefused: t2.lintRefused })}` };

    // T3-MISSING-CODE — pin = a non-code file only, the cell names a code path not on main (→ newFiles) → the test candidate is
    // still authored (the lint counts newFiles code) and the goal goes in · a cell id with no letters/digits → no «.test.ts» candidate
    ctx.recorder.step('T3-MISSING-CODE');
    const miss = { cell: 'MISS-CELL', files: ['graphs/policies/x.yaml'], confidence: 'high' as const, missing: ['src/kit/zeta/new-thing.ts'], why: 'scene' };
    const missTests = pinTests('MISS-CELL', miss.files, tree, policy, miss.missing);
    const missGoal = buildRefillGoal(cell('MISS-CELL', 'P0', 'src/kit/zeta/new-thing.ts 신설'), VERSION, miss, policy, missTests);
    if (missTests.newFile !== 'src/kit/zeta/miss-cell.test.ts' || testFileGap(missGoal.goal, missGoal.files))
      return { ok: false, diff: `T3-MISSING-CODE: ${JSON.stringify(missTests)} · lint ${testFileGap(missGoal.goal, missGoal.files)}` };
    if (pinTests('---', ['src/kit/alpha/a1.ts'], tree, policy).newFile !== null) return { ok: false, diff: 'T3-MISSING-CODE: empty kebab produced a «.test.ts» candidate' };

    // T4-NO-REAUTHOR — a cell the authoring lint refused (pin store lintRefusedAt) is not re-authored by the next tick in the window
    ctx.recorder.step('T4-NO-REAUTHOR');
    const t4 = await tick(join(ctx.universeRoot, 'T4'), [pathCells[1]!], { queue: 0, idle: 3,
      seedPins: { 'PATH-CELL-2': { files: ['src/kit/alpha/a2.ts'], confidence: 'high', lintRefusedAt: new Date(NOW.getTime() - 60_000).toISOString() } } });
    if (t4.injected.length || t4.skipped['recently-injected'] !== 1) return { ok: false, diff: `T4-NO-REAUTHOR: ${JSON.stringify({ injected: t4.injected, skipped: t4.skipped })}` };

    // L1-LADDER — high/medium 0 · low line+2 (12-11 19:20 live: «exhausted · low 40») → rung (a) the brain promotes line−2 cells
    // (files on origin/main → medium) · cell line−1 answers a path not on main (refused) · cell line answers nothing → rung (b) both
    // go in as low pins with the expansion brief → queue = line · every grade ⊕ reason in the pin store and ledger
    ctx.recorder.step('L1-LADDER');
    // the ladder fills the last `span` seats under the line (span = 6 at most — the scene's 12-file low pool and the promote round
    // stay inside the policy caps at any line · PIPELINE-SUPPLY-REFILL-15 lifted the line 6 → 15)
    const span = Math.min(line, 6), base = line - span;
    const lows = Array.from({ length: span + 2 }, (_, i) => lowCell(i + 1));
    const asked: string[] = [];
    const brain = (route: string, prompt: string): string | null => {
      const n = Number(/CELL LQCELL-K(\d+)/u.exec(prompt)?.[1]);
      asked.push(`${route}#${n}`);
      if (!prompt.includes(`src/kit/qpool/k${n}.ts`)) return '{"files": []}';   // the candidates reach the brain
      if (n <= span - 2) return `{"files": ["src/kit/qpool/k${n}.ts"], "world": "dsp"}`;
      if (n === span - 1) return '{"files": ["src/kit/qpool/ghost.ts"]}';
      return null;
    };
    const l1 = await tick(join(ctx.universeRoot, 'L1'), lows, { queue: base, idle: 3, brain });
    ctx.recorder.event('supply.refill', { step: 'L1-LADDER', status: l1.status, injected: l1.injected, ladder: l1.ladder });
    const wantPromoted = lows.slice(0, span - 2).map(c => c.id);
    const wantLow = [`LQCELL-K${span - 1}`, `LQCELL-K${span}`];
    if (l1.queueAfter < line || l1.status !== 'filled' || JSON.stringify(l1.ladder.promoted) !== JSON.stringify(wantPromoted) || JSON.stringify(l1.ladder.lowBrief) !== JSON.stringify(wantLow))
      return { ok: false, diff: `L1-LADDER: ${JSON.stringify({ status: l1.status, queue: l1.queueAfter, ladder: l1.ladder })}` };
    const l1shape = goalShapeDiff(l1);
    if (l1shape) return { ok: false, diff: `L1-LADDER: ${l1shape}` };
    const promotedDoc = l1.goals['LQCELL-K1'] ?? '', lowDoc = l1.goals[`LQCELL-K${span - 1}`] ?? '';
    if (!promotedDoc.includes('pin medium · llm-promote') || promotedDoc.includes('확장 브리프') || !lowDoc.includes('## 낮은 확신 pin — 확장 브리프') || lowDoc.includes('qpool/ghost.ts'))
      return { ok: false, diff: 'L1-LADDER: goal grade lines wrong (promoted ≠ medium · low without brief · refused path leaked)' };
    // a low-brief pin is a guess: never the cell's «대상 경로:» line · a promoted (origin/main-checked) pin is
    if (l1.lines.some(x => wantLow.some(id => x.startsWith(`${id}|`))) || !l1.lines.includes('LQCELL-K1|대상 경로: src/kit/qpool/k1.ts'))
      return { ok: false, diff: `L1-LADDER: cell lines ${JSON.stringify(l1.lines)}` };
    const p1 = l1.pins['LQCELL-K1'], pl = l1.pins[`LQCELL-K${span - 1}`];
    if (p1?.ladder !== 'promoted' || p1.confidence !== 'medium' || pl?.ladder !== 'low-brief' || !pl.ladderWhy?.includes('not on origin/main') || !l1.ledger.some(r => r.includes('"event":"supply.refill.promote"')))
      return { ok: false, diff: `L1-LADDER: grade/reason not in the pin store or ledger: ${JSON.stringify({ p1, pl, ledger: l1.ledger.length })}` };
    // every asked cell hit the first route once (≤ max_per_tick) · an unanswered cell fell through every route
    const { brain_routes: routes, max_per_tick: askMax } = loadRefillPolicy().ladder.promote;
    const askedCells = Math.min(span + 2, askMax);
    if (asked.filter(x => x.startsWith(`${routes[0]}#`)).length !== askedCells || !routes.every(r => asked.includes(`${r}#${span}`)))
      return { ok: false, diff: `L1-LADDER: brain calls ${JSON.stringify(asked)}` };

    // L2-LOW-CAP — no brain answers at all → only low-brief goals, at most the policy cap · the rest are out with the reason
    ctx.recorder.step('L2-LOW-CAP');
    const cap = loadRefillPolicy().ladder.low_max_per_tick;
    const l2 = await tick(join(ctx.universeRoot, 'L2'), lows, { queue: base, idle: 3, brain: () => null });
    if (l2.ladder.promoted.length || l2.ladder.lowBrief.length !== Math.min(cap, span) || l2.injected.length !== Math.min(cap, span)
      || (cap < span && !Object.values(l2.ladder.out).some(w => w.includes(`low cap ${cap}`))))
      return { ok: false, diff: `L2-LOW-CAP: ${JSON.stringify({ injected: l2.injected, ladder: l2.ladder })}` };

    // OLD-LADDER — the same low pool, the code before (no ladder: promotion off · low not allowed) → exhausted · 0 injected
    ctx.recorder.step('OLD-LADDER');
    const oldPolicy = { ...policy, require_idle_host: false, ladder: { ...policy.ladder, promote: { ...policy.ladder.promote, enabled: false }, allow_low_when_exhausted: false } };
    const poolRepo: PinRepo = { tree, grepMany: terms => new Map(terms.map(t => [t, Object.entries(MAIN).filter(([, x]) => x.includes(t)).map(([f]) => f)])) };
    const oldL = refillTick({ queue: 0, need: line, idleHosts: 1 }, oldPolicy, {
      boards: () => [{ version: VERSION, items: lows }],
      exclusions: () => ({ mainLog: '', openPrCells: new Set(), conductorLive: new Set(), recentlyInjected: new Set() }),
      repo: () => poolRepo, hot: () => new Set(), clock: () => 0,
      inject: goals => ({ ok: true, injected: goals.map(g => g.id) }), recordPins: () => {}, ledgerLine: () => {},
    });
    if (oldL.status !== 'exhausted' || oldL.injected.length || oldL.pins.low !== lows.length) return { ok: false, diff: `OLD-LADDER: ${oldL.status} injected ${oldL.injected.length} low ${oldL.pins.low}` };

    // L3-NO-GLM — authoring never rides GLM: a GLM route in ladder.promote.brain_routes is a policy error
    ctx.recorder.step('L3-NO-GLM');
    const raw = readFileSync(new URL('../../../../graphs/policies/supply-refill.yaml', import.meta.url), 'utf8');
    let glmRefused = false;
    try { loadRefillPolicy(raw.replace(/brain_routes: \[[^\]]*\]/u, 'brain_routes: [glm-5-turbo]')); } catch (e) { glmRefused = String(e).includes('GLM'); }
    if (!glmRefused) return { ok: false, diff: 'L3-NO-GLM: a GLM authoring route passed the loader' };
    return { ok: true };
  },
}];
