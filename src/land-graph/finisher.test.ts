import { appendBatchKpi } from './finisher-kpi.js';
import { fileDeskStore, finish, parseJobKinds } from '../kit/gate-desk/index.js';
import { rehomeDesk } from './land-desk.js';
import { rehomeOne } from './receipt-rehome.js';
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readReceipt } from '../cli/land-graph-cli.js';
import { appendKnob, knobPath, loadElanLedgerPolicy, readKnobs } from '../kit/elan-ledger/index.js';
import { FINISHER_RESOLVE_KNOB, readFinisherResolve, readFinisherConcurrency, setFinisherConcurrency, setFinisherKnob, sweepFinisherKnobs } from './finisher-knob.js';
import { matchCell } from './cell-link.js';
import { FINISH_JOB_MAX_MS, finishKindFor, jobKey, readBook, runFinisher, settle, stalePrs, writeBook, type FinishJob } from './finisher.js';
import { appendLedger, decide, readLedger, tickLand, type Facts, type Focused, type LandDeps, type PrInfo, type Receipt } from './land-graph.js';

const ORG = join(mkdtempSync(join(tmpdir(), 'lf-org-')), 'federation.yaml');
writeFileSync(ORG, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
const hx = (n: number, c = 'a') => `${String(n).padStart(6, '0')}${c.repeat(34)}`;
const mk = (n: number, o: Partial<PrInfo> = {}): PrInfo => ({ number: n, head: hx(n), base: 'main', draft: false, state: 'OPEN', title: `pr ${n}`, author: 'TC', files: [`src/f${n}.ts`], headRef: `b${n}`, createdAt: '2026-11-26T05:00:00Z', ...o });
const rc = (pr: number, head: string, o: Partial<Receipt> = {}): Receipt => ({ dir: `/r/${pr}-${head.slice(0, 12)}-minim5`, head, host: 'minim5', focused: [`src/f${pr}.test.ts`], rawDir: '', focusedExit: 0, ...o });

test('a cached pregate pass without a receipt does not suppress receipt recovery', () => {
  const pr = mk(7);
  const book = { jobs: { [jobKey(pr.number, pr.head)]: { pr: pr.number, head: pr.head, kind: 'pregate' as const, state: 'pass' as const, at: '2026-12-23T00:00:00Z', why: 'same-head receipt on file' } } };
  const launched: number[] = [];
  const result = runFinisher(book, [{ pr, kind: 'pregate', need: 'receipt' }], {
    now: () => new Date('2026-12-23T01:00:00Z'), alive: () => false, hasReceipt: () => null,
    launchPregate: p => { launched.push(p.number); return { ok: true, pid: 42 }; },
    refresh: () => ({ result: 'error' }),
  }, true);
  expect(launched).toEqual([7]);
  expect(result[0]?.state).toBe('queued');
});

describe('BASELINE-FAIL-NONBLOCK · decide', () => {
  const pr = mk(1);
  const facts = (r: Receipt, focused: Focused): Facts => ({ org: { path: ORG }, pr, receipt: r, olderReceiptHead: null, focused, hold: null, security: [], landedBefore: false });
  test('swept exit 1 with pregate name diff new 0 → land · the why records the diff, never «N fail»', () => {
    const d = decide(facts(rc(1, pr.head, { focusedExit: 1, focusedBaseline: { mine: 3, onMain: 4, newFailures: [] } }), { swept: true, exit: 1 }));
    expect(d.action).toBe('land');
    expect(d.why).toContain('name diff new 0 · 3 also red on main (4)');
    expect(/\b[1-9]\d*\s*fail/i.test(d.why)).toBe(false);
  });
  test('raw 2 fail with name diff new 0 → land · new failures → refuse · no baseline record → refuse', () => {
    expect(decide(facts(rc(1, pr.head, { focusedBaseline: { mine: 2, onMain: 2, newFailures: [] } }), { pass: 20, fail: 2 })).action).toBe('land');
    expect(decide(facts(rc(1, pr.head, { focusedBaseline: { mine: 2, onMain: 1, newFailures: ['a > b'] } }), { pass: 20, fail: 2 })).cls).toBe('baseline-failing-focused');
    expect(decide(facts(rc(1, pr.head, { focusedExit: 1 }), { swept: true, exit: 1 })).cls).toBe('baseline-failing-focused');
  });
  test('readReceipt carries a well-formed focusedBaseline only', () => {
    const d = mkdtempSync(join(tmpdir(), 'lf-rc-'));
    writeFileSync(join(d, 'receipt.json'), JSON.stringify({ head: hx(1), focused: ['a.test.ts'], steps: [{ name: 'focused', exit: 1 }], focusedBaseline: { mine: 2, onMain: 2, newFailures: [] } }));
    expect(readReceipt(d)?.focusedBaseline).toEqual({ mine: 2, onMain: 2, newFailures: [] });
    writeFileSync(join(d, 'receipt.json'), JSON.stringify({ head: hx(1), focusedBaseline: { mine: 'x' } }));
    expect(readReceipt(d)?.focusedBaseline).toBeUndefined();
  });
});

test('book retention uses the supplied clock rather than the wall clock', () => {
  const root = mkdtempSync(join(tmpdir(), 'lf-clock-'));
  const now = Date.parse('2026-01-10T00:00:00Z');
  const book = { jobs: {
    recent: { pr: 1, head: 'a', kind: 'pregate' as const, state: 'failed' as const, at: '2026-01-09T00:00:00Z' },
    old: { pr: 2, head: 'b', kind: 'pregate' as const, state: 'failed' as const, at: '2026-01-01T00:00:00Z' },
  } };
  writeBook(root, book, now);
  expect(Object.keys(readBook(root).jobs)).toEqual(['recent']);
});

describe('finishKindFor', () => {
  test('receipt gaps → pregate · stale base → refresh (same-repo only) · others → none', () => {
    expect(['no-receipt', 'stale-head'].map(c => finishKindFor(c as never, {}))).toEqual(['pregate', 'pregate']);
    expect(finishKindFor('baseline-failing-focused', { noBaselineInReceipt: true })).toBe('pregate');
    expect(finishKindFor('baseline-failing-focused', {})).toBeNull();
    expect(finishKindFor('stale-base-revert', {})).toBe('refresh');
    expect(finishKindFor('merge-conflict', { crossRepo: true })).toBeNull();
    expect(finishKindFor('tsc', {})).toBeNull();
  });
});

describe('stalePrs', () => {
  test('open > 24 h with reason, oldest first', () => {
    const now = Date.parse('2026-11-27T08:00:00Z');
    const prs = [mk(1, { createdAt: '2026-11-27T07:00:00Z' }), mk(2, { createdAt: '2026-11-25T08:00:00Z' }), mk(3, { createdAt: '2026-11-26T06:00:00Z' })];
    expect(stalePrs(prs, new Map([[2, 'wait no-receipt']]), now)).toEqual([{ pr: 2, ageH: 48, reason: 'wait no-receipt' }, { pr: 3, ageH: 26, reason: 'unknown' }]);
  });
});

/**
 * 07:3x queue replay (CEO 11-27): 37 open PRs — 4 eligible · 13 no-receipt · 3 stale-head · 4 baseline (2 with the
 * pregate name diff, 2 old receipts without it) · 3 stacked on a merged base · 4 stale-base refusals · 6 RED.
 */
/** Landable now = passed every gate and only waits for a land slot (the sim runs with slots 0). */
const landable = (r: { decisions: Array<{ why: string }> }) => r.decisions.filter(x => x.why.startsWith('slots')).length;
const seed = (s: string, q: ReturnType<typeof queue>) => { for (const p of q.refusedStale) appendLedger(s, { at: '2026-11-27T07:30:00Z', pr: p.number, head: p.head, mode: 'live', event: 'refused', cls: 'stale-base-revert', why: 'x' }); };

function queue(refreshCount = 4) {
  const prs: PrInfo[] = []; const receipts = new Map<string, Receipt>(); const focused = new Map<string, Focused>();
  const older = new Map<number, string>(); const refusedStale: PrInfo[] = [];
  let n = 41000;
  const put = (pr: PrInfo, r: Receipt | null, f?: Focused) => { prs.push(pr); if (r) { receipts.set(`${pr.number}@${pr.head}`, r); focused.set(r.dir, f ?? { pass: 9, fail: 0 }); } };
  for (let i = 0; i < 4; i++) { const p = mk(n++); put(p, rc(p.number, p.head)); }
  for (let i = 0; i < 13; i++) put(mk(n++), null);
  for (let i = 0; i < 3; i++) { const p = mk(n++); put(p, null); older.set(p.number, hx(p.number, 'f')); }
  for (let i = 0; i < 2; i++) { const p = mk(n++); put(p, rc(p.number, p.head, { focusedExit: 1, focusedBaseline: { mine: 2, onMain: 2, newFailures: [] } }), { swept: true, exit: 1 }); }
  for (let i = 0; i < 2; i++) { const p = mk(n++); put(p, rc(p.number, p.head, { focusedExit: 1 }), { swept: true, exit: 1 }); }
  for (let i = 0; i < 3; i++) { const p = mk(n++, { base: `stack-${i}` }); put(p, rc(p.number, p.head)); }
  for (let i = 0; i < refreshCount; i++) { const p = mk(n++); put(p, rc(p.number, p.head)); refusedStale.push(p); }
  for (let i = 0; i < 6; i++) { const p = mk(n++); put(p, rc(p.number, p.head, { focusedBaseline: { mine: 2, onMain: 0, newFailures: ['x > y'] } }), { pass: 8, fail: 2 }); }
  return { prs, receipts, focused, older, refusedStale };
}

function deps(q: ReturnType<typeof queue>, stateRoot: string, o: { finisher: boolean; live: boolean }) {
  const launched: number[] = []; const pending: Array<{ pr: PrInfo; due: number }> = []; let tickNo = 0;
  const retargeted: number[] = []; const pushed: number[] = []; const posts: string[] = [];
  const d: LandDeps = {
    now: () => new Date('2026-11-27T07:40:00Z'), stateRoot, mode: o.live ? 'live' : 'shadow', slots: 0, org: { path: ORG },
    listPrs: async () => q.prs.map(p => ({ ...p })), prNow: async n => q.prs.find(p => p.number === n) ?? null,
    receipt: (pr, head) => q.receipts.get(`${pr}@${head}`) ?? null,
    olderReceiptHead: pr => q.older.get(pr) ?? null,
    focused: r => q.focused.get(r.dir) ?? 'unreadable', security: () => [],
    land: async () => ({ rc: 99, text: 'never' }), post: (to, b) => { posts.push(`${to} ${b}`); }, record: () => {},
    baseMerged: pr => pr.base.startsWith('stack-'),
    retargetToMain: pr => { retargeted.push(pr.number); const p = q.prs.find(x => x.number === pr.number)!; p.base = 'main'; return { ok: true }; },
    ...(o.finisher ? { finisher: {
      // A pregate light run lands its green receipt one tick later (with the A244 name diff).
      launchPregate: (pr: PrInfo) => { launched.push(pr.number); pending.push({ pr, due: tickNo }); return { ok: true, pid: 100000 + pr.number }; },
      alive: () => false,
      refresh: (pr: PrInfo) => {
        pushed.push(pr.number); const p = q.prs.find(x => x.number === pr.number)!; p.head = hx(pr.number, 'e');
        return { result: 'merged' as const, newHead: p.head };
      },
    } } : {}),
  };
  const tick = async () => {
    for (const j of pending.filter(x => x.due <= tickNo)) {
      const cur = q.prs.find(p => p.number === j.pr.number)!;
      if (cur.head === j.pr.head) { const r = rc(cur.number, cur.head, { focusedBaseline: { mine: 0, onMain: 0, newFailures: [] } }); q.receipts.set(`${cur.number}@${cur.head}`, r); q.focused.set(r.dir, { pass: 7, fail: 0 }); }
    }
    tickNo++;
    return tickLand(d);
  };
  return { d, tick, launched, retargeted, pushed, posts };
}

describe('LAND-OWNS-RECEIPT · 07:3x queue replay', () => {
  test.each([0, 1])('synthetic no-author-receipt: focused exit %i controls fake landing on same PR/head', async (exit) => {
    const root = mkdtempSync(join(tmpdir(), 'land-own-sim-'));
    const p = mk(42001);
    let receipt: Receipt | null = null;
    const launched: Array<{ pr: number; head: string }> = [];
    let fakeLands = 0;
    let merged = false;
    const d: LandDeps = {
      now: () => new Date('2026-11-27T07:40:00Z'), stateRoot: root, mode: 'live', slots: 1, org: { path: ORG },
      listPrs: async () => [p], prNow: async () => ({ ...p, state: merged ? 'MERGED' : 'OPEN' }),
      receipt: (n, h) => n === p.number && h === p.head ? receipt : null,
      olderReceiptHead: () => null, focused: () => ({ swept: true, exit }), security: () => [],
      land: async (pr, r) => { expect([pr.number, pr.head, r.head]).toEqual([p.number, p.head, p.head]); fakeLands++; merged = true; return { rc: 0, text: '' }; },
      post: () => {}, record: () => {},
      finisher: { launchPregate: pr => { launched.push({ pr: pr.number, head: pr.head }); return { ok: true, pid: 1 }; }, alive: () => false, refresh: () => ({ result: 'error' }) },
    };
    await tickLand(d);
    expect(launched).toEqual([{ pr: p.number, head: p.head }]);
    expect(fakeLands).toBe(0);
    receipt = rc(p.number, p.head, { focusedExit: exit });
    await tickLand(d);
    expect(fakeLands).toBe(exit === 0 ? 1 : 0);
  });
  test('without the finisher only 4 of 37 are ready', async () => {
    const q = queue(); const s = mkdtempSync(join(tmpdir(), 'lf-q0-'));
    seed(s, q);
    const { d } = deps(q, s, { finisher: false, live: true });
    const res = await tickLand({ ...d, baseMerged: undefined, dry: true });
    expect([res.decisions.length, landable(res)]).toEqual([37, 4 + 2]); // baseline name diff already lifts the 2 with a pregate record
  });

  test('plan (dry) shows retarget + the first 3 pregates as would-run, rest busy, and launches nothing', async () => {
    const q = queue(); const s = mkdtempSync(join(tmpdir(), 'lf-q1-'));
    seed(s, q);
    const { d, launched, retargeted } = deps(q, s, { finisher: true, live: true });
    const res = await tickLand({ ...d, dry: true });
    expect(landable(res)).toBe(4 + 2 + 3);
    expect(res.finisher!.filter(f => f.kind === 'refresh').map(f => f.state)).toEqual(['would-run', 'would-run', 'would-run', 'busy']);
    expect(res.finisher!.filter(f => f.kind === 'retarget').map(f => f.state)).toEqual(['would-run', 'would-run', 'would-run']);
    expect(res.finisher!.filter(f => f.kind === 'pregate' && f.state === 'would-run')).toHaveLength(3);
    expect([launched.length, retargeted.length]).toEqual([0, 0]);
  });

  test('live ticks: bounded launches, dedupe per head, refresh → re-pregate, ready rises to 31 (6 RED stay)', async () => {
    const q = queue(); const s = mkdtempSync(join(tmpdir(), 'lf-q2-'));
    seed(s, q);
    const { tick, launched, retargeted, pushed, posts } = deps(q, s, { finisher: true, live: true });
    const first = await tick();
    expect(retargeted).toHaveLength(3);
    expect(pushed).toHaveLength(3); // refresh cap per tick — the 4th goes next tick
    expect(launched).toHaveLength(3);
    expect(Object.values(readBook(s).jobs).filter(j => j.state === 'running')).toHaveLength(3);
    expect(landable(first)).toBe(4 + 2 + 3);
    const readyByTick = [landable(first)];
    for (let i = 0; i < 12; i++) readyByTick.push(landable(await tick()));
    expect(pushed).toHaveLength(4);
    expect(readyByTick[readyByTick.length - 1]).toBe(37 - 6);
    for (let i = 1; i < readyByTick.length; i++) expect(readyByTick[i]!).toBeGreaterThanOrEqual(readyByTick[i - 1]!);
    expect(new Set(launched).size).toBe(launched.length); // one job per (PR, head) — every PR head pregated once
    expect(launched).toHaveLength(13 + 3 + 2 + 4);
    expect(posts.filter(p => /no-receipt|stale-head/.test(p))).toEqual([]); // the graph owns these — no author card
  });

  test('Guardian changes the next live tick from 3+3 to 6+6', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lf-knob-'));
    try {
      const q = queue(12);
      seed(root, q);
      const { tick, launched, pushed } = deps(q, root, { finisher: true, live: true });
      await tick();
      expect([launched.length, pushed.length]).toEqual([3, 3]);
      const row = setFinisherConcurrency(root, 6, 'Drain the backlog', new Date('2026-11-27T07:40:00Z'));
      expect(row).toMatchObject({ elan: 'GUARDIAN', knob: 'land.finisher.concurrency', from: 3, to: 6, reason: 'Drain the backlog', status: 'applied', revert_if: 'finisher_batch_done_per_h <= 6', verify_at: '2026-11-27T08:40:00.000Z' });
      await tick();
      expect([launched.length - 3, pushed.length - 3]).toEqual([6, 6]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('autofix batches use the same Guardian cap', () => {
    const root = mkdtempSync(join(tmpdir(), 'lf-knob-autofix-'));
    try {
      const candidates = Array.from({ length: 8 }, (_, i) => ({
        pr: mk(i + 1), kind: 'autofix' as const, red: { dir: '/red', failed: [{ name: 'diff-check', exit: 1 }] },
      }));
      const fixed: number[] = [];
      const deps = {
        stateRoot: root, now: () => new Date('2026-11-27T07:40:00Z'),
        launchPregate: () => ({ ok: false }), alive: () => false, hasReceipt: () => null,
        refresh: () => ({ result: 'error' as const }),
        autofix: (pr: PrInfo) => { fixed.push(pr.number); return { result: 'fixed' as const }; },
      };
      runFinisher({ jobs: {} }, candidates, deps, true);
      expect(fixed).toEqual([1, 2, 3]);
      setFinisherConcurrency(root, 100, 'Drain the backlog', deps.now());
      fixed.length = 0;
      runFinisher({ jobs: {} }, candidates, deps, true);
      expect(fixed).toEqual([1, 2, 3, 4, 5, 6]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test.each([
    ['out of range', 3, 3],
    ['unreadable', 3, 3],
    ['frozen', 6, 6],
  ] as const)('land tick honors the %s ledger case', async (kind, pregates, refreshes) => {
    const root = mkdtempSync(join(tmpdir(), 'lf-knob-edge-'));
    try {
      const q = queue(12);
      seed(root, q);
      const { d, launched, pushed } = deps(q, root, { finisher: true, live: true });
      const row = setFinisherConcurrency(root, 6, 'Drain the backlog', d.now());
      const file = knobPath(root, 'GUARDIAN', loadElanLedgerPolicy());
      if (kind === 'unreadable') {
        rmSync(file);
        mkdirSync(file);
      } else if (kind === 'out of range') {
        appendKnob(file, [{ ...row, to: 99 }]);
      } else {
        appendKnob(file, [{ ...row, status: 'frozen', from: 6, to: 4 }]);
        expect(() => setFinisherConcurrency(root, 4, 'Try another cap', d.now())).toThrow('is frozen');
      }
      await tickLand(d);
      expect([launched.length, pushed.length]).toEqual([pregates, refreshes]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('a pregate that exits without a green receipt → needs-finisher card once, no relaunch', async () => {
    const s = mkdtempSync(join(tmpdir(), 'lf-q3-')); mkdirSync(join(s, 'land-graph'), { recursive: true });
    const p = mk(42000, { author: 'MK' }); const posts: string[] = []; const launched: number[] = [];
    const d: LandDeps = {
      now: () => new Date('2026-11-27T07:40:00Z'), stateRoot: s, mode: 'live', slots: 0, org: { path: ORG },
      listPrs: async () => [p], prNow: async () => p, receipt: () => null, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
      land: async () => ({ rc: 99, text: '' }), post: (to, b) => { posts.push(`${to} ${b}`); }, record: () => {},
      finisher: { launchPregate: pr => { launched.push(pr.number); return { ok: true, pid: 1 }; }, alive: () => false, refresh: () => ({ result: 'error' }) },
    };
    await tickLand(d); await tickLand(d); await tickLand(d);
    expect(launched).toEqual([42000]);
    expect(posts.filter(x => x.includes('needs-finisher'))).toHaveLength(2); // author + landing owner, once
  });

  test('refresh conflict → needs-finisher card with the conflicted files', async () => {
    const s = mkdtempSync(join(tmpdir(), 'lf-q4-'));
    const p = mk(42100); const posts: string[] = [];
    appendLedger(s, { at: '2026-11-27T07:30:00Z', pr: p.number, head: p.head, mode: 'live', event: 'refused', cls: 'merge-conflict', why: 'x' });
    const d: LandDeps = {
      now: () => new Date('2026-11-27T07:40:00Z'), stateRoot: s, mode: 'live', slots: 0, org: { path: ORG },
      listPrs: async () => [p], prNow: async () => p, receipt: (n, h) => rc(n, h), olderReceiptHead: () => null, focused: () => ({ pass: 3, fail: 0 }), security: () => [],
      land: async () => ({ rc: 99, text: '' }), post: (to, b) => { posts.push(`${to} ${b}`); }, record: () => {},
      finisher: { launchPregate: () => ({ ok: false }), alive: () => false, refresh: () => ({ result: 'conflict', why: 'src/a.ts' }) },
    };
    const res = await tickLand(d);
    expect(res.finisher?.[0]).toMatchObject({ kind: 'refresh', state: 'conflict' });
    expect(posts.some(x => x.includes('needs-finisher') && x.includes('src/a.ts'))).toBe(true);
  });
});

describe('finisher restart and graph handoff', () => {
  function setup(n: number, conflict = false) {
    const stateRoot = mkdtempSync(join(tmpdir(), 'lf-restart-'));
    const p = mk(n, { author: 'MK' });
    let available = conflict;
    let launches = 0;
    const posts: string[] = [];
    if (conflict) appendLedger(stateRoot, { at: new Date().toISOString(), pr: p.number, head: p.head, mode: 'live', event: 'refused', cls: 'merge-conflict', why: 'conflict' });
    const deps = (): LandDeps => ({
      now: () => new Date(), stateRoot, mode: 'live', slots: 0, org: { path: ORG },
      listPrs: async () => [p], prNow: async () => p,
      receipt: (n, h) => available && n === p.number && h === p.head ? rc(n, h) : null,
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => ({ rc: 99, text: '' }), post: (to, body) => { posts.push(`${to} ${body}`); }, record: () => {},
      finisher: { launchPregate: () => { launches++; return { ok: true, pid: 1 }; }, alive: () => false,
        refresh: () => ({ result: 'conflict', why: 'src/a.ts' }) },
    });
    return { stateRoot, p, deps, posts, supply: () => { available = true; }, launches: () => launches };
  }
  test('normal: same-head receipt survives restart and reaches graph', async () => {
    const x = setup(45001);
    await tickLand(x.deps());
    expect(x.launches()).toBe(1);
    x.supply();
    const result = await tickLand(x.deps());
    expect(readBook(x.stateRoot).jobs[`${x.p.number}@${x.p.head}`]?.state).toBe('pass');
    expect(result.decisions[0]?.why).toContain('slots');
    await tickLand(x.deps());
    expect(x.launches()).toBe(1);
  });
  test('edge: dead pregate records reason and durable recipients without relaunch after restart', async () => {
    const x = setup(45002);
    await tickLand(x.deps());
    await tickLand(x.deps());
    const cards = readLedger(x.stateRoot).filter(r => r.event === 'card' && r.cls === 'needs-finisher');
    expect(readBook(x.stateRoot).jobs[`${x.p.number}@${x.p.head}`]?.why).toContain('without a green receipt');
    expect(cards[0]?.to).toContain('MK');
    expect(cards[0]?.to).toContain('TC');
    await tickLand(x.deps());
    expect(readLedger(x.stateRoot).filter(r => r.event === 'card' && r.cls === 'needs-finisher')).toHaveLength(1);
    expect(x.launches()).toBe(1);
  });
  test('edge: refresh conflict preserves files and recipients after restart', async () => {
    const x = setup(45003, true);
    await tickLand(x.deps());
    await tickLand(x.deps());
    const job = readBook(x.stateRoot).jobs[jobKey(x.p.number, x.p.head, 'refresh')];
    const cards = readLedger(x.stateRoot).filter(r => r.event === 'card' && r.cls === 'needs-finisher');
    expect(job?.state).toBe('conflict');
    expect(job?.why).toContain('src/a.ts');
    expect(cards).toHaveLength(1);
    expect(cards[0]?.to).toContain('MK');
    expect(cards[0]?.to).toContain('TC');
  });
});

describe('STALE-PR-24H reap', () => {
  const base = (s: string, prs: PrInfo[], closed: number[]): LandDeps => ({
    now: () => new Date('2026-11-27T08:00:00Z'), stateRoot: s, mode: 'shadow', slots: 1, org: { path: ORG },
    listPrs: async () => prs, prNow: async () => null, receipt: () => null, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
    land: async () => ({ rc: 99, text: '' }), post: () => {}, record: () => {},
    superseded: p => p.number === 2, closePr: p => { closed.push(p.number); return { ok: true }; },
  });
  test('synthetic reap apply reports without invoking close on any PR', async () => {
    const runId = 'stale-pr-24h-synth-40432-guard-v1';
    const prs = [mk(1, { createdAt: '2026-11-25T08:00:00Z' }), mk(2, { createdAt: '2026-11-25T08:00:00Z' }), mk(3, { createdAt: '2026-11-26T08:00:00Z' })];
    const closed: number[] = [];
    const result = await tickLand({ ...base(mkdtempSync(join(tmpdir(), 'lf-synth-')), prs, closed), synthetic: true, reap: 'apply' });
    expect(result.stale?.map(x => x.pr)).toEqual([1, 2]);
    expect(result.reaped?.map(x => [x.pr, x.action])).toEqual([[2, 'would-close']]);
    expect(closed).toEqual([]);
    console.log(JSON.stringify({ runId, stale: result.stale, reaped: result.reaped, closeCalls: closed.length }));
  });
  test('dry lists only provably superseded stale PRs · apply closes them', async () => {
    const prs = [mk(1, { createdAt: '2026-11-25T08:00:00Z' }), mk(2, { createdAt: '2026-11-25T08:00:00Z' }), mk(3, { createdAt: '2026-11-27T07:00:00Z' })];
    const closed: number[] = [];
    const dry = await tickLand({ ...base(mkdtempSync(join(tmpdir(), 'lf-r-')), prs, closed), dry: true, reap: 'dry' });
    expect(dry.stale!.map(x => x.pr)).toEqual([1, 2]);
    expect(dry.reaped).toEqual([{ pr: 2, action: 'would-close', why: 'open 48h · its whole diff is already in main (superseded)' }]);
    expect(closed).toEqual([]);
    const app = await tickLand({ ...base(mkdtempSync(join(tmpdir(), 'lf-r-')), prs, closed), dry: true, reap: 'apply' });
    expect([app.reaped![0]!.action, closed]).toEqual(['closed', [2]]);
  });
});

describe('LAND-CELL-LINK', () => {
  const item = (id: string, o: Record<string, unknown> = {}) => ({ id, title: `${id} title`, status: 'yellow', updatedAt: '2026-11-27T00:00:00Z', ...o }) as never;
  const items = [item('LAND-OWNS-RECEIPT'), item('GRAPH-RUNNER-X', { evidence: 'src/graph/runner.ts · #39000' }), item('A1'), item('DONE-1', { status: 'green', evidence: '#41555' })];
  test('already cited · body cell line · title start · branch · files · none', () => {
    expect(matchCell(mk(41555), items)).toEqual({ id: 'DONE-1', basis: 'already' });
    expect(matchCell(mk(1, { body: 'S…\n칸: A1\n' }), items)).toEqual({ id: 'A1', basis: 'cell-line' });
    expect(matchCell(mk(2, { title: 'LAND-OWNS-RECEIPT finisher' }), items)).toEqual({ id: 'LAND-OWNS-RECEIPT', basis: 'title-strong' });
    expect(matchCell(mk(3, { headRef: 'op/land-owns-receipt' }), items)).toEqual({ id: 'LAND-OWNS-RECEIPT', basis: 'branch' });
    expect(matchCell(mk(4, { files: ['src/graph/runner.ts', 'src/graph/runner.test.ts'] }), items)).toEqual({ id: 'GRAPH-RUNNER-X', basis: 'files' });
    expect(matchCell(mk(5, { files: ['src/graph/runner.test.ts'] }), items)).toBeNull();
  });
  test('tick: plan says would-attach / landed-no-cell · live attaches before the merge', async () => {
    const s = mkdtempSync(join(tmpdir(), 'lf-c-'));
    const a = mk(43001, { body: '칸: A1' }); const b = mk(43002);
    const attached: string[] = []; const order: string[] = [];
    const d: LandDeps = {
      now: () => new Date('2026-11-27T07:40:00Z'), stateRoot: s, mode: 'live', slots: 2, org: { path: ORG },
      listPrs: async () => [a, b], prNow: async n => ({ ...(n === a.number ? a : b), state: order.includes(`land ${n}`) ? 'MERGED' : 'OPEN' }),
      receipt: (n, h) => rc(n, h), olderReceiptHead: () => null, focused: () => ({ pass: 3, fail: 0 }), security: () => [],
      land: async p => { order.push(`land ${p.number}`); return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
      cellLink: p => matchCell(p, items), attachCell: (cell, p) => { attached.push(`${cell} #${p.number}`); order.push(`attach ${p.number}`); return { ok: true }; },
    };
    const plan = await tickLand({ ...d, dry: true });
    expect(plan.cells).toEqual([{ pr: 43001, cell: 'A1', basis: 'cell-line', action: 'would-attach' }, { pr: 43002, cell: null, action: 'landed-no-cell' }]);
    expect(attached).toEqual([]);
    const live = await tickLand(d);
    expect(live.landed).toEqual([43001, 43002]);
    expect(order).toEqual(['attach 43001', 'land 43001', 'land 43002']);
    expect(live.cells?.[0]?.action).toBe('attached');
  });
});

describe('SMART-MERGE · retarget then rebuild', () => {
  test('a stacked PR whose base merged is retargeted and rebuilt — never landed on its old head the same tick', async () => {
    const q = queue(); const s = mkdtempSync(join(tmpdir(), 'lf-sm-'));
    const { d } = deps(q, s, { finisher: true, live: true });
    const res = await tickLand({ ...d, dry: true, smartMerge: { mergedHeads: () => [], mergedBaseHead: () => 'c'.repeat(40) } });
    const stacked = q.prs.filter(p => p.base.startsWith('stack-')).map(p => p.number);
    expect(stacked).toHaveLength(3);
    for (const n of stacked) {
      expect(res.decisions.filter(x => x.pr === n).map(x => [x.action, x.why])).toEqual([['wait', 'rebuild onto main after retarget']]);
    }
    expect(res.finisher!.filter(f => f.kind === 'rebuild').map(f => f.pr)).toEqual(stacked);
  });
});

describe('live finisher writer fencing', () => {
  test('old-head writer blocks landing; once dead the current verified head lands', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'lf-writer-fence-'));
    const p = mk(47001); const oldHead = hx(47001, 'b'); let alive = true; let lands = 0;
    writeBook(stateRoot, { jobs: { [jobKey(p.number, oldHead)]: { pr: p.number, head: oldHead, kind: 'pregate', state: 'running', at: new Date().toISOString(), pid: 42 } } });
    const d: LandDeps = {
      now: () => new Date(), stateRoot, mode: 'live', slots: 1,
      listPrs: async () => [p], prNow: async () => p,
      receipt: (_n, h) => h === p.head ? rc(p.number, p.head) : null,
      olderReceiptHead: () => null, focused: () => ({ pass: 9, fail: 0 }), security: () => [],
      land: async () => { lands++; return { rc: 0, text: '' }; }, post: () => {}, record: () => {},
      finisher: { launchPregate: () => ({ ok: false }), alive: () => alive, refresh: () => ({ result: 'error' }) },
    };
    const first = await tickLand(d);
    expect(lands).toBe(0);
    expect(first.decisions[0]?.why).toContain('finisher in flight');
    alive = false;
    await tickLand(d);
    expect(lands).toBe(1);
  });
  test('a live old pregate remains running despite a receipt and timeout', () => {
    const at = '2025-01-01T00:00:00.000Z';
    const job: FinishJob = { pr: 77, head: 'abc', kind: 'pregate', state: 'running', at, pid: 42 };
    const book = { version: 1 as const, jobs: { [jobKey(77, 'abc', 'pregate')]: job } };
    const deps = { now: () => new Date(Date.parse(at) + FINISH_JOB_MAX_MS + 1000), hasReceipt: () => ({ baseline: true }), alive: () => true, headNow: () => 'abc' } as any;
    expect(settle(book, deps)).toHaveLength(0);
    expect(book.jobs[jobKey(77, 'abc', 'pregate')]?.state).toBe('running');
    deps.alive = () => false;
    expect(settle(book, deps)).toHaveLength(1);
    expect(book.jobs[jobKey(77, 'abc', 'pregate')]?.state).toBe('pass');
  });
  test('a live old resolver remains a writer even after timeout', () => {
    const at = '2025-01-01T00:00:00.000Z';
    const job = { pr: 77, head: 'abc', kind: 'refresh' as const, state: 'resolving' as const, at, pid: 43 };
    const book = { version: 1 as const, jobs: { [jobKey(77, 'abc', 'refresh')]: job } };
    const deps = { now: () => new Date(Date.parse(at) + FINISH_JOB_MAX_MS + 1000), hasReceipt: () => null, alive: () => true, headNow: () => 'abc' } as any;
    expect(settle(book, deps)).toHaveLength(0);
    expect(book.jobs[jobKey(77, 'abc', 'refresh')]?.state).toBe('resolving');
  });
});


test('receipt supply with no job records no-job and reuses the same head after completion', () => {
  const root = mkdtempSync(join(tmpdir(), 'lf-no-job-'));
  try {
    const now = Date.parse('2026-12-14T13:11:00Z');
    const kinds = parseJobKinds(readFileSync(new URL('../../graphs/policies/job-kinds.yaml', import.meta.url), 'utf8'));
    const store = fileDeskStore(root);
    const desk = rehomeDesk(store, kinds, 5, () => ({ stranded: false, why: 'no same-head receipt' }), () => now);
    const pr = mk(46371);
    const supply = () => rehomeOne(desk, pr.number, pr.head, 0, undefined, 'receipt supply: no same-head receipt');
    const first = supply();
    expect(first.action).toBe('requested');
    expect(supply().action).toBe('in-flight');
    const [job] = store.list();
    expect(job?.params.regate).toBe('no-job');
    if (!job) throw new Error('missing pregate job');
    store.write({ ...job, status: 'running', host: 'host-a' });
    finish(store, job.key, job.attempt, { rc: 0 }, now);
    expect(supply().action).toBe('spent');
    expect(store.list().map(j => [j.key, j.attempt])).toEqual([[job.key, 1]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// LAND-FINISHER-RESOLVE-SPLIT (OP 12-15 02:3x · batches 01:59 · 02:14 KST): pregates and LLM capsules no longer share one count.
describe('LAND-FINISHER-RESOLVE-SPLIT', () => {
  const at = '2026-12-14T17:14:00Z';
  const runningPregates = () => ({ jobs: Object.fromEntries([1, 2, 3].map(n => [`${n}@x`, { pr: n, head: 'x', kind: 'pregate' as const, state: 'running' as const, at, pid: 100 + n }])) });
  const llmDeps = (root: string, launched: number[]) => ({
    stateRoot: root, now: () => new Date(at), alive: () => true, hasReceipt: () => null,
    launchPregate: () => ({ ok: true, pid: 1 }),
    refresh: () => ({ result: 'needs-llm' as const, why: 'src/shared.ts' }),
    launchResolve: (pr: PrInfo) => { launched.push(pr.number); return { ok: true, pid: 2 }; },
  });
  test('three running pregates fill the pregate cap and the LLM capsules still launch', () => {
    const root = mkdtempSync(join(tmpdir(), 'lf-split-'));
    try {
      const launched: number[] = [];
      const out = runFinisher(runningPregates(), [{ pr: mk(11), kind: 'pregate' }, { pr: mk(21), kind: 'refresh' }, { pr: mk(22), kind: 'refresh' }], llmDeps(root, launched), true);
      expect(out.map(o => [o.pr, o.state])).toEqual([[11, 'busy'], [21, 'resolving'], [22, 'resolving']]);
      expect(out[0]!.why).toBe('finisher 3/3 running');
      expect(launched).toEqual([21, 22]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('the capsule knob caps capsules alone · 0 turns them off · the door clamps into land-finisher.yaml resolve.clamp', () => {
    const root = mkdtempSync(join(tmpdir(), 'lf-split-knob-'));
    try {
      expect(readFinisherResolve(root)).toBe(3);
      const row = setFinisherKnob(root, FINISHER_RESOLVE_KNOB, 1, 'one capsule at a time', new Date(at));
      expect(row).toMatchObject({ elan: 'GUARDIAN', knob: 'land.finisher.resolve', from: 3, to: 1, status: 'applied' });
      const launched: number[] = [];
      const out = runFinisher({ jobs: {} }, [21, 22].map(n => ({ pr: mk(n), kind: 'refresh' as const })), llmDeps(root, launched), true);
      expect(out.map(o => o.state)).toEqual(['resolving', 'busy']);
      expect(out[1]!.why).toBe('finisher 1/1 resolving');
      appendKnob(knobPath(root, 'GUARDIAN', loadElanLedgerPolicy()), [{ ...row, status: 'kept' }]);
      const row2 = setFinisherKnob(root, FINISHER_RESOLVE_KNOB, 0, 'capsules off', new Date(Date.parse(at) + 1));
      launched.length = 0;
      expect(runFinisher({ jobs: {} }, [{ pr: mk(23), kind: 'refresh' }], llmDeps(root, launched), true).map(o => o.why)).toEqual(['finisher 0/0 resolving']);
      expect(launched).toEqual([]);
      appendKnob(knobPath(root, 'GUARDIAN', loadElanLedgerPolicy()), [{ ...row2, status: 'kept' }]);
      expect(setFinisherKnob(root, FINISHER_RESOLVE_KNOB, 99, 'too many', new Date(Date.parse(at) + 2))).toMatchObject({ to: 6, clamped: true });
      // the pregate knob is unchanged by the capsule knob
      expect(setFinisherConcurrency(root, 4, 'pregates', new Date(at))).toMatchObject({ knob: 'land.finisher.concurrency', from: 3, to: 4 });
      expect(() => setFinisherKnob(root, 'land.finisher.other', 2, 'nope', new Date(at))).toThrow('Unknown finisher knob');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

// r1 #46490 C2: every live finisher tick reports the KPI window in its tick file — a tick that harvested nothing still reads the
// earlier rows, an empty window reads null.
describe('LAND-FINISHER-CONCURRENCY-KNOB ① · the land tick reports finisherKpi', () => {
  test('no harvest this tick → earlier rows in the window give the value · empty window → null · last-tick.json carries it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lf-kpi-tick-'));
    try {
      const q = queue(2);
      seed(root, q);
      const { d } = deps(q, root, { finisher: true, live: true });
      const desk = { open: () => [] as number[], submit: () => 'land-finisher-sim', collect: () => {} };
      const live = { ...d, finisherDesk: desk };
      const empty = await tickLand(live);
      expect(empty.finisherKpi).toEqual({ finisher_batch_done_per_h: null, refresh_busy_skips: null });
      expect(JSON.parse(readFileSync(join(root, 'land-graph', 'last-tick.json'), 'utf8')).finisherKpi).toEqual({ finisher_batch_done_per_h: null, refresh_busy_skips: null });
      mkdirSync(join(root, 'land-graph'), { recursive: true });
      writeFileSync(join(root, 'land-graph', 'finisher-kpi.jsonl'), `${JSON.stringify({ at: '2026-11-27T07:20:00Z', done: 4, busy: 2, refreshBusy: 2 })}\n`);
      const later = await tickLand(live);
      expect(later.finisherKpi).toEqual({ finisher_batch_done_per_h: 4, refresh_busy_skips: 2 });
      expect(JSON.parse(readFileSync(join(root, 'land-graph', 'last-tick.json'), 'utf8')).finisherKpi).toEqual({ finisher_batch_done_per_h: 4, refresh_busy_skips: 2 });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

test('finisher owner verifies, rejects foreign KPI, reverts twice and freezes', () => {
  const root = mkdtempSync(join(tmpdir(), 'knob-verify-'));
  try {
    const t = new Date('2026-12-15T00:00:00Z');
    expect(() => setFinisherConcurrency(root, 6, 'bad', t, { revertIf: 'test.queue >= 6' })).toThrow('readable KPI');
    const path = knobPath(root, 'GUARDIAN', loadElanLedgerPolicy());
    for (let i = 0; i < 2; i++) {
      const now = new Date(t.getTime() + i * 61 * 60_000);
      const row = setFinisherConcurrency(root, 6, 'test', now);
      expect(row.status).toBe('applied');
      appendBatchKpi(root, { at: row.verify_at, done: 6, busy: 0, refreshBusy: 0 });
      sweepFinisherKnobs(root, new Date(row.verify_at));
      expect(readFinisherConcurrency(root)).toBe(3);
    }
    expect(readKnobs(path).map(r => r.status)).toEqual(['applied', 'reverted', 'applied', 'reverted', 'frozen']);
    expect(() => setFinisherConcurrency(root, 6, 'again', new Date(t.getTime() + 122 * 60_000))).toThrow('frozen');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
