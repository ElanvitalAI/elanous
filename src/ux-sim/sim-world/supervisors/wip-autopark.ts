// SIM-WORLD supervisors · WIP-GUARD-AUTOPARK (대표 12-01 06:1x «agy 손들이 놀고 있다 · 작업 완료 뒤 다음 배정이 빠르게 안 된다»).
// The live replay: HAND-AGY-2 held LOOP-TAB-PARITY (owner OP · writer HAND-AGY-2) whose PR #41085 was ready with a same-head
// PREGATE-GREEN receipt; 66 min later (writer lease 45 min run out) `eln work next` answered exit 4 «concurrent claim already
// holds LOOP-TAB-PARITY» on every try — the pre-check dropped the lease-expired cell from «mine» (so it was not excluded)
// while the SQLite fence read the raw writer. The hand idled until someone ran `eln work block --on TRAIN-MANAGER`.
// Per seed (ctx.seed … ctx.seed+4: the minutes since the claim · filler cells), on the REAL ledger (SQLite · a fresh root per
// case) with the REAL workNext / workNextAcrossBoards and the REAL autoParkOf (local facts: evidence pr:<N> · receipt ·
// snapshot draft flag · local ref head):
//   P1 ready ⊕ green receipt, no block, lease run out → the hand claims a NEW cell (exit 0) · one auto-park row owner JUDGE-BUTLER
//   P2 the same with a PASS verdict → claims · park owner TRAIN-MANAGER
//   P3 the same inside the lease (20 min) → claims
//   P4 control: the local PR ref moved past the receipt's head → exit 4 «continue your own cell» (no claim, no wip-conflict)
//   P5 control: the PR is a draft → exit 4 continue
//   P6 control: no PR facts, lease run out → exit 4 continue its own cell (never a phantom «concurrent claim»)
// Engine legacy = one board (workNext) · graph = the board walk (the next cell on the NEXT board · the fence reads both).
// Expected values are literals or come from how the world was built.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { addItem, listChecklist, setItem, setWriterIf, swapOwnerIf } from '../../../release-loop/checklist.js';
import { loadPullPolicy } from '../../../kit/work-pull/index.js';
import { workNextAcrossBoards } from '../../../kit/work-pull/board-walk.js';
import { autoParkOf, type ParkFacts } from '../../../kit/work-pull/autopark.js';
import { workNext, type BoardCell, type WorkNextDeps, type WorkNextResult } from '../../../steward/space/work-next.js';
import { handSwitchFrom, type HandSwitchSources } from '../../../kit/work-pull/hand-switch-live.js';
import { situationLine } from '../../../kit/liaison/index.js';
import { writeSituation } from '../../../kit/liaison/live.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const MIN = 60_000;
const HAND = 'HAND-92'; // the live HAND-AGY-2 (a fresh universe declares only legacy-form seat names)
const HEAD = '7bda80c6f04bda639c4708a5137ecfe9c4ff697e';
const MOVED = '1111111111111111111111111111111111111111';
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

type Case = 'P1' | 'P2' | 'P3' | 'P4' | 'P5' | 'P6';
interface CaseOut { readonly code: number; readonly cell: string | undefined; readonly line: string; readonly parks: readonly Record<string, unknown>[]; readonly writerCells: readonly string[] }

function factsFor(c: Case): ParkFacts | null {
  if (c === 'P6') return null;
  return {
    receipts: [{ pr: 41085, head12: HEAD.slice(0, 12), status: 'LIGHT_PASS_NOT_FULL_GATE', atMs: 1 }],
    verdicts: c === 'P2' ? [{ pr: 41085, head12: HEAD.slice(0, 12), kind: 'jud', verdict: 'PASS' }] : [],
    prOf: (n) => (n === 41085 ? { number: 41085, head: HEAD, draft: c === 'P5' } : undefined),
    localHeadOf: (n) => (n === 41085 && c === 'P4' ? MOVED : undefined),
  };
}

function runCase(root: string, c: Case, engine: string, sinceClaimMin: number, fillers: number): CaseOut {
  mkdirSync(root, { recursive: true });
  setElanousConfigDir(root, 'programmatic');
  const policy = loadPullPolicy();
  const parkV = '9.9.1';
  const nextV = engine === 'graph' ? '9.9.2' : '9.9.1'; // graph: the next cell sits on the NEXT walked board (fence across boards)
  addItem(parkV, { id: 'LOOP-TAB-PARITY', title: 'tab ↔ loop parity', priority: 'P1', doneCriterion: 'E4' });
  setItem(parkV, 'LOOP-TAB-PARITY', { owner: 'OP', evidence: '측정 원문: prose PR #40947 · #40950\npr:41085\nfile:/x/PREGATE-GREEN/41085-7bda80c6f04b-h1/receipt.json' }, 'sim');
  const w = setWriterIf(parkV, 'LOOP-TAB-PARITY', { expectedOwner: 'OP', expectedWriter: null, to: HAND, actor: HAND, reason: 'sim claim' });
  if (w.outcome !== 'swapped') throw new Error(`writer seed ${w.outcome}`);
  for (let i = 0; i < fillers; i++) {
    addItem(nextV, { id: `NEXT-${i}`, title: `next cell ${i}`, priority: 'P1', doneCriterion: 'next' });
    setItem(nextV, `NEXT-${i}`, { owner: 'OP' }, 'sim');
  }
  const now = Date.now() + sinceClaimMin * MIN;
  const facts = factsFor(c);
  const rows: Record<string, unknown>[] = [];
  const depsFor = (v: string): WorkNextDeps => ({
    now: () => now, version: v, cells: () => listChecklist(v).items as readonly BoardCell[],
    scopeOf: (s) => (s === 'OP' ? 'OP' : 'OP'), homeScope: 'OP', lastActiveMs: () => undefined,
    isCoordinator: (s) => s === 'OP', isJudge: () => false, policy: () => policy,
    swap: (id, input) => swapOwnerIf(v, id, input), setWriter: (id, input) => setWriterIf(v, id, input),
    ...(facts ? { parkOf: (cell: BoardCell) => autoParkOf(cell, facts) } : {}),
    record: (row) => { rows.push(row); },
  });
  const r: WorkNextResult = engine === 'graph'
    ? workNextAcrossBoards(HAND, { versions: ['9.9.1', '9.9.2'], depsFor })
    : workNext(HAND, depsFor('9.9.1'));
  const writerCells = ['9.9.1', '9.9.2'].flatMap((v) => listChecklist(v).items.filter((i) => (i as { writer?: { seat?: string } }).writer?.seat === HAND).map((i) => i.id)).sort();
  return { code: r.code, cell: 'cell' in r ? r.cell?.id : undefined, line: r.line, parks: rows.filter((x) => x.outcome === 'auto-park'), writerCells };
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const prev = getElanousConfigDirOverride();
  const rows: unknown[] = [];
  try {
    for (let k = 0; k < 5; k++) {
      const seed = ctx.seed + k;
      const sinceClaimMin = 46 + ((seed * 17) % 60); // 46..105 min — the 45-min writer lease has run out
      const fillers = 1 + (seed % 3);
      const at = (c: Case, min = sinceClaimMin): CaseOut => runCase(join(ctx.universeRoot, `s${seed}-${ctx.engine}-${c}`), c, ctx.engine, min, fillers);
      const p1 = at('P1');
      if (p1.code !== 0 || !p1.cell?.startsWith('NEXT-')) return fail('P1 ready+green parked cell still blocks the claim', JSON.stringify({ seed, p1 }));
      if (p1.parks.length !== 1 || p1.parks[0]!.owner !== 'JUDGE-BUTLER' || p1.parks[0]!.cell !== 'LOOP-TAB-PARITY' || p1.parks[0]!.wait !== 'awaiting-verdict')
        return fail('P1 park row', JSON.stringify(p1.parks));
      if (p1.writerCells.join(',') !== ['LOOP-TAB-PARITY', p1.cell].sort().join(',')) return fail('P1 writer rows', JSON.stringify(p1.writerCells));
      const p2 = at('P2');
      if (p2.code !== 0 || p2.parks[0]?.owner !== 'TRAIN-MANAGER' || p2.parks[0]?.wait !== 'awaiting-land') return fail('P2 PASS verdict → land train park', JSON.stringify(p2));
      const p3 = at('P3', 20);
      if (p3.code !== 0 || !p3.cell?.startsWith('NEXT-')) return fail('P3 inside the lease', JSON.stringify(p3));
      for (const c of ['P4', 'P5', 'P6'] as const) {
        const o = at(c);
        if (o.code !== 4 || o.cell !== 'LOOP-TAB-PARITY' || !o.line.includes('continue your own cell') || o.line.includes('concurrent claim') || o.parks.length)
          return fail(`${c} control must continue its own cell`, JSON.stringify({ seed, o }));
        if (o.writerCells.join(',') !== 'LOOP-TAB-PARITY') return fail(`${c} wrote a claim`, JSON.stringify(o.writerCells));
      }
      rows.push({ seed, sinceClaimMin, fillers, claimed: p1.cell });
    }
  } finally {
    resetElanousConfigDir(); if (prev) setElanousConfigDir(prev, 'programmatic');
  }
  ctx.recorder.event('wip-autopark', { engine: ctx.engine, rows });
  return { ok: true };
}

// SUP-HAND-SWITCH-KPI — «손 전환 지연» (배정 A = DSP) from local rows only. Per seed the first hand's switch takes `fast` min:
//   K1 HAND-A: claim X → its PR (branch hand-a/…, title names X) first green → claim Y after `fast` min (closed episode)
//   K2 HAND-B: claim Z → `eln work block` → work next answers empty → 15 min no claim → slow «준비 칸 0»
//   K3 HAND-C: first green → wip-conflict rows → slow «WIP 막힘» · K4 HAND-D raised hand → «✋» · K5 HAND-E no pull → «연료»
//   K6 HAND-F: claimed W, then a late green receipt of its OLD cell's PR → no episode (it already moved on)
//   K7 a draft PR's green receipt and an old head's receipt (PR #1 head b…, now a…) are no hand-off · the situation line carries «손 전환 p50 <fast>m/≤3m · 10m+ 4(…)».
async function runKpi(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const rows: unknown[] = [];
  for (let k = 0; k < 5; k++) {
    const seed = ctx.seed + k;
    const fast = 1 + (seed % 4); // 1..4 min
    const now = Date.parse('2026-12-01T06:30:00.000Z');
    const t = (min: number): string => new Date(now - min * MIN).toISOString();
    const ms = (min: number): number => now - min * MIN;
    const src: HandSwitchSources = {
      receipts: () => [
        { pr: 1, head12: 'a'.repeat(12), status: 'LIGHT_PASS_NOT_FULL_GATE', atMs: ms(40) }, { pr: 1, head12: 'b'.repeat(12), status: 'PASS', atMs: ms(5) },
        { pr: 3, head12: 'c'.repeat(12), status: 'PASS', atMs: ms(20) }, { pr: 4, head12: 'd'.repeat(12), status: 'PASS', atMs: ms(25) },
        { pr: 5, head12: 'e'.repeat(12), status: 'PASS', atMs: ms(30) }, { pr: 6, head12: 'f'.repeat(12), status: 'PASS', atMs: ms(10) },
        { pr: 7, head12: '7'.repeat(12), status: 'PASS', atMs: ms(12) }, { pr: 9, head12: '9'.repeat(12), status: 'RED', atMs: ms(12) },
      ],
      openPrs: () => [
        { number: 1, branch: 'hand-a/x', title: 'feat: x (CELL-X)', draft: false, head: `${'a'.repeat(12)}0000` }, { number: 3, branch: 'hand-c/c', title: 'CELL-C', draft: false, head: 'c'.repeat(40) },
        { number: 4, branch: 'hand-d/d', title: 'CELL-D', draft: false, head: 'd'.repeat(40) }, { number: 5, branch: 'hand-e/e', title: 'CELL-E', draft: false, head: 'e'.repeat(40) },
        { number: 6, branch: 'hand-f/old', title: 'CELL-F-OLD', draft: false, head: 'f'.repeat(40) }, { number: 7, branch: 'hand-g/g', title: 'CELL-G', draft: true, head: '7'.repeat(40) },
      ],
      autoParks: () => [],
      blocks: () => [{ op: 'block', at: t(15), version: '9.9.1', cell: 'CELL-Z', by: 'HAND-B', on: 'TC' }],
      pulls: () => [
        { at: t(60), seat: 'HAND-A', outcome: 'claimed', cell: 'CELL-X' }, { at: new Date(ms(40) + fast * MIN).toISOString(), seat: 'HAND-A', outcome: 'claimed', cell: 'CELL-Y' },
        { at: t(50), seat: 'HAND-B', outcome: 'claimed', cell: 'CELL-Z' }, { at: t(12), seat: 'HAND-B', outcome: 'empty' },
        { at: t(50), seat: 'HAND-C', outcome: 'claimed', cell: 'CELL-C' }, { at: t(18), seat: 'HAND-C', outcome: 'lost', cell: 'Q', why: 'wip-conflict', conflict: 'CELL-C' },
        { at: t(50), seat: 'HAND-D', outcome: 'claimed', cell: 'CELL-D' }, { at: t(50), seat: 'HAND-E', outcome: 'claimed', cell: 'CELL-E' },
        { at: t(50), seat: 'HAND-F', outcome: 'claimed', cell: 'CELL-F-OLD' }, { at: t(30), seat: 'HAND-F', outcome: 'claimed', cell: 'CELL-W' },
        { at: t(50), seat: 'HAND-G', outcome: 'claimed', cell: 'CELL-G' },
      ],
      facts: () => [],
      raised: () => new Set(['HAND-D']),
    };
    const h = handSwitchFrom(src, now, 10, 24 * 60 * MIN);
    const slow = h.slow.map((e) => `${e.seat}:${e.reason}`).join(' ');
    if (h.p50Min !== fast || h.closed !== 1) return fail('K1 closed episode p50', JSON.stringify({ seed, fast, p50: h.p50Min, closed: h.closed, eps: h.episodes }));
    if (slow !== 'HAND-E:연료 HAND-D:✋ HAND-C:WIP 막힘 HAND-B:준비 칸 0') return fail('K2–K5 slow hands ⊕ reasons', slow);
    if (h.episodes.some((e) => e.seat === 'HAND-F' || e.seat === 'HAND-G')) return fail('K6/K7 no episode', JSON.stringify(h.episodes));
    const dir = join(ctx.universeRoot, `kpi-${ctx.engine}-${seed}`); mkdirSync(dir, { recursive: true });
    const tp = { now: new Date(now).toISOString(), targets: { landsPerH: 20, greensPerH: 10 }, landsLastHour: 5, greensLastHour: 3, land: null, hands: null, frozen: null, readyCells: 9, awaitingPregate: null };
    const sit = writeSituation(dir, tp, dir, { reviewCap: () => null, handSwitch: { sources: src, nowMs: now, wantMin: 3, slowMin: 10, windowH: 24 } });
    if (!sit || sit.handSwitchP50 !== fast) return fail('K7 situation field', JSON.stringify(sit?.handSwitch));
    const line = situationLine(sit);
    if (!line.includes(`손 전환 p50 ${fast}m/≤3m · 10m+ 4(HAND-E 연료 30m·HAND-D ✋ 25m·HAND-C WIP 막힘 20m)`)) return fail('K7 situation line', line);
    rows.push({ seed, fast, slow: h.slow.length });
  }
  ctx.recorder.event('hand-switch-kpi', { engine: ctx.engine, rows });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUP-WIP-AUTOPARK',
  title: 'a hand whose cell is PR ready ⊕ same-head green receipt claims its next cell without `eln work block` — after its writer lease ran out too · a moved head / draft / no PR keeps it on its own cell, never a phantom concurrent claim',
  run,
}, {
  id: 'SUP-HAND-SWITCH-KPI',
  title: '«손 전환 지연» = a hand\'s hand-off (first green receipt of its ready PR · block) → its next claim · p50 on the situation line · a hand past 10 min named with its reason (WIP 막힘 · 준비 칸 0 · ✋ · 연료) · a late receipt of a left cell and a draft are no hand-off',
  run: runKpi,
}];
