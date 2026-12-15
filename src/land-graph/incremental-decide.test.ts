// LAND-DECIDE-INCREMENTAL (0.4.3 P0) unit + E4 verification:
//   - Dirty-set classification (cache-miss, head-changed, meta-changed, receipt-changed, hold-changed,
//     main-touched-files vs unrelated main move cache hit, finisher-changed, forced).
//   - 250-PR tickLand incremental reuse: cold evaluates 250, warm evaluates only 3 dirty PRs (247 reused,
//     0 per-PR receipt/focused calls on unchanged PRs, last-tick.json decideMs << 60000 ms).
//   - Immediate single-PR re-decide (`redecideSinglePr`) on smart-merge / finisher push updates ledger.jsonl
//     and graph status latest row from stale `@oldHead refused merge-conflict` to `@newHead` in milliseconds.
//   - Fail-safe recovery on corrupt decide-cache.json and unreadable main git diff (`null`).
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appendRepairRow } from '../kit/smart-merge/repair-lane.js';
import { buildIncrementalDecideDeps } from '../cli/land-graph-cli.js';
import {
  classifyPrDirtyReason,
  decideCachePath,
  prHoldFingerprint,
  prMetaHash,
  readDecideCache,
  redecideSinglePr,
  type DecideCacheEntry,
  type IncrementalDecideDeps,
} from './incremental-decide.js';
import {
  appendLedger,
  readLedger,
  setHold,
  tickLand,
  type LandDeps,
  type PrInfo,
  type Receipt,
} from './land-graph.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeRoot(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `land-decide-inc-${label}-`));
  tempDirs.push(dir);
  return dir;
}

const sha = (tag: string, n: number): string => `${tag}${String(n).padStart(40 - tag.length, '0')}`;

function makePr(n: number, overrides: Partial<PrInfo> = {}): PrInfo {
  return {
    number: n,
    head: sha('a', n),
    base: 'main',
    draft: false,
    state: 'OPEN',
    title: `feat: change #${n}`,
    author: 'HAND-AGY-3',
    files: [`src/mod-${n}/index.ts`],
    headRef: `hand-agy-3/pr-${n}`,
    ...overrides,
  };
}

function makeGreenReceipt(pr: number, head: string): Receipt {
  return {
    dir: `/receipts/PREGATE-GREEN/${pr}-${head.slice(0, 12)}-sim`,
    head,
    host: 'sim',
    focused: [`src/mod-${pr}/index.test.ts`],
    rawDir: '',
    focusedExit: 0,
    grade: 'L2',
  };
}

describe('LAND-DECIDE-INCREMENTAL', () => {
  test('classifyPrDirtyReason distinguishes cache hits from head/meta/receipt/hold/main-touched-files changes', () => {
    const pr = makePr(101, { files: ['src/a.ts', 'src/b.ts'] });
    const metaHash = prMetaHash(pr);
    const holdFp = prHoldFingerprint(undefined);
    const prev: DecideCacheEntry = {
      pr: pr.number,
      head: pr.head,
      base: pr.base,
      draft: pr.draft,
      state: pr.state,
      metaHash,
      receiptFp: 'g:101-a00000000000-sim:100||rev:0|tri:0|led:0',
      holdFp,
      mainSha: sha('m', 1),
      action: 'wait',
      cls: 'no-receipt',
      why: 'no same-head receipt',
      decidedLand: false,
      receipt: null,
      baselineDiff: null,
      refusalCtx: 'ctx1',
      decidedAt: '2026-12-01T07:00:00.000Z',
    };

    // Unchanged on same main -> reuse (null)
    expect(classifyPrDirtyReason({
      pr, prev, metaHash, receiptFp: prev.receiptFp, holdFp,
      mainSha: sha('m', 1), mainChangedFiles: new Set(),
    })).toBeNull();

    // Main moved, touched UNRELATED files only -> reuse (null)
    expect(classifyPrDirtyReason({
      pr, prev, metaHash, receiptFp: prev.receiptFp, holdFp,
      mainSha: sha('m', 2), mainChangedFiles: new Set(['src/other.ts']),
    })).toBeNull();

    // Main moved and touched one of this PR's files -> main-touched-files
    expect(classifyPrDirtyReason({
      pr, prev, metaHash, receiptFp: prev.receiptFp, holdFp,
      mainSha: sha('m', 2), mainChangedFiles: new Set(['src/b.ts']),
    })).toBe('main-touched-files');

    // Main diff unreadable (null) on moved main -> fail-safe main-touched-files
    expect(classifyPrDirtyReason({
      pr, prev, metaHash, receiptFp: prev.receiptFp, holdFp,
      mainSha: sha('m', 2), mainChangedFiles: null,
    })).toBe('main-touched-files');

    // Head changed -> head-changed
    expect(classifyPrDirtyReason({
      pr: { ...pr, head: sha('b', 101) }, prev, metaHash, receiptFp: prev.receiptFp, holdFp,
      mainSha: sha('m', 1), mainChangedFiles: new Set(),
    })).toBe('head-changed');

    // New receipt fingerprint -> receipt-changed
    expect(classifyPrDirtyReason({
      pr, prev, metaHash, receiptFp: 'g:101-a00000000000-sim:200||rev:0|tri:0|led:0', holdFp,
      mainSha: sha('m', 1), mainChangedFiles: new Set(),
    })).toBe('receipt-changed');

    // Hold changed -> hold-changed
    expect(classifyPrDirtyReason({
      pr, prev, metaHash, receiptFp: prev.receiptFp, holdFp: prHoldFingerprint({ by: 'JUD', reason: 'hold' }),
      mainSha: sha('m', 1), mainChangedFiles: new Set(),
    })).toBe('hold-changed');

    // PR metadata (labels/body/base) changed -> meta-changed
    const edited = { ...pr, labels: ['p0'] };
    expect(classifyPrDirtyReason({
      pr: edited, prev, metaHash: prMetaHash(edited), receiptFp: prev.receiptFp, holdFp,
      mainSha: sha('m', 1), mainChangedFiles: new Set(),
    })).toBe('meta-changed');

    // Cache miss when no prior entry
    expect(classifyPrDirtyReason({
      pr, prev: undefined, metaHash, receiptFp: prev.receiptFp, holdFp,
      mainSha: sha('m', 1), mainChangedFiles: new Set(),
    })).toBe('cache-miss');
  });

  test('same-head needs-rebuild removes the cached land verdict and prevents single-PR re-admission', async () => {
    const stateRoot = makeRoot('repair-exclusion');
    const pr = makePr(101);
    const other = makePr(102);
    const now = () => new Date('2026-12-01T07:10:00.000Z');
    const deps: LandDeps = {
      now, stateRoot, mode: 'shadow', slots: 2,
      listPrs: async () => [pr, other],
      prNow: async (n) => [pr, other].find(p => p.number === n) ?? null,
      receipt: makeGreenReceipt,
      olderReceiptHead: () => null,
      focused: () => ({ pass: 1, fail: 0 }),
      security: () => [],
      land: async () => ({ rc: 0, text: '' }),
      post: () => {},
      record: () => {},
      incremental: {
        mainSha: () => sha('m', 1),
        mainChangedFiles: () => new Set(),
        receiptFingerprint: () => 'green',
      },
    };
    await tickLand(deps);
    expect(readDecideCache(stateRoot).entries[pr.number]?.action).toBe('land');
    const repair = { at: now().toISOString(), result: 'needs-rebuild', why: 'repair attempts exhausted' } as const;
    appendRepairRow(stateRoot, { ...repair, pr: pr.number, head: pr.head });
    appendRepairRow(stateRoot, { ...repair, pr: other.number, head: sha('b', other.number) });
    appendRepairRow(stateRoot, { ...repair, pr: other.number, head: other.head, synthetic: true });

    expect(readDecideCache(stateRoot).entries[pr.number]).toBeUndefined();
    const warm = await tickLand(deps);
    expect(warm.decisions.find(d => d.pr === pr.number)).toMatchObject({ action: 'skip', why: expect.stringContaining('needs-rebuild') });
    expect(JSON.parse(readFileSync(decideCachePath(stateRoot), 'utf8')).entries[pr.number]).toBeUndefined();
    expect(readDecideCache(stateRoot).entries[other.number]?.action).toBe('land');
    expect(redecideSinglePr(deps, pr, { trigger: 'repair', now: now() }).action).toBe('skip');
    expect(readLedger(stateRoot).filter(row => row.pr === pr.number && row.event === 'decision').at(-1)?.action).toBe('skip');
    const refreshed = { ...pr, head: sha('b', pr.number) };
    expect(redecideSinglePr(deps, refreshed, { trigger: 'repair-push', now: now() }).action).toBe('land');
    expect(readDecideCache(stateRoot).entries[pr.number]).toMatchObject({ head: refreshed.head, action: 'land' });
  });

  test('250-PR tickLand reuses 247 unchanged PRs on warm tick, evaluates only 3 dirty PRs, and keeps decideMs well under 60000ms', async () => {
    const stateRoot = makeRoot('bench-250');
    const prs = Array.from({ length: 250 }, (_, idx) => makePr(40001 + idx));
    let currentMain = sha('m', 1);
    let mainDelta = new Set<string>();
    const receiptFps = new Map<number, string>(prs.map((p) => [p.number, `none:${p.head.slice(0, 12)}`]));
    const receipts = new Map<number, Receipt>();
    const receiptCalls: number[] = [];

    const incremental: IncrementalDecideDeps = {
      mainSha: () => currentMain,
      mainChangedFiles: (from, to) => (from === to ? new Set() : mainDelta),
      receiptFingerprint: (pr) => receiptFps.get(pr) ?? '',
    };

    const makeDeps = (): LandDeps => ({
      now: () => new Date('2026-12-01T07:10:00.000Z'),
      stateRoot,
      mode: 'shadow',
      slots: 2,
      listPrs: async () => prs,
      prNow: async (n) => prs.find((p) => p.number === n) ?? null,
      receipt: (pr, head) => {
        receiptCalls.push(pr);
        const r = receipts.get(pr);
        return r && r.head === head ? r : null;
      },
      olderReceiptHead: () => null,
      focused: () => ({ pass: 10, fail: 0 }),
      security: () => [],
      land: async () => ({ rc: 0, text: '' }),
      post: () => {},
      record: () => {},
      incremental,
    });

    // Cold tick: all 250 PRs evaluated, cache persisted.
    const cold = await tickLand(makeDeps());
    expect(cold.incremental).toEqual({
      evaluated: 250,
      reused: 0,
      mainSha: sha('m', 1),
      reasons: { 'cache-miss': 250 },
      singlePrRedecided: 0,
    });
    expect(receiptCalls.length).toBe(250);
    expect(Object.keys(readDecideCache(stateRoot).entries).length).toBe(250);

    // Mutate exactly 3 PRs:
    //   1) #40005 head moved (head-changed)
    //   2) #40010 main touched its file (main-touched-files)
    //   3) #40020 received a new GREEN receipt (receipt-changed)
    // Also move main with an unrelated file `src/unrelated.ts` to prove the other 247 stay cached.
    prs[4] = { ...prs[4]!, head: sha('b', 40005) };
    currentMain = sha('m', 2);
    mainDelta = new Set(['src/unrelated.ts', 'src/mod-40010/index.ts']);
    const r20 = makeGreenReceipt(40020, prs[19]!.head);
    receipts.set(40020, r20);
    receiptFps.set(40020, `green:${r20.head.slice(0, 12)}:t2`);
    receiptCalls.length = 0;

    const warm = await tickLand(makeDeps());
    expect(warm.incremental).toEqual({
      evaluated: 3,
      reused: 247,
      mainSha: sha('m', 2),
      reasons: {
        'head-changed': 1,
        'main-touched-files': 1,
        'receipt-changed': 1,
      },
      singlePrRedecided: 0,
    });
    expect(receiptCalls.sort((a, b) => a - b)).toEqual([40005, 40010, 40020]);
    expect(warm.decisions.find((d) => d.pr === 40020)?.action).toBe('land');
    // 출처: 내부 문서 `CONDUCTOR` — LAND-DECIDE-INCREMENTAL done-when (last-tick.json decideMs p50 <= 60000)
    expect(warm.phases!.decideMs).toBeLessThan(60_000);

    const lastTick = JSON.parse(readFileSync(join(stateRoot, 'land-graph', 'last-tick.json'), 'utf8')) as {
      phases: { decideMs: number };
      incremental: { evaluated: number; reused: number };
    };
    expect(lastTick.incremental.evaluated).toBe(3);
    expect(lastTick.incremental.reused).toBe(247);
    // 출처: 내부 문서 `CONDUCTOR` — LAND-DECIDE-INCREMENTAL done-when (last-tick.json decideMs p50 <= 60000)
    expect(lastTick.phases.decideMs).toBeLessThan(60_000);
  });

  test('redecideSinglePr after smart-merge push immediately flips graph status row from stale merge-conflict to new head', () => {
    const stateRoot = makeRoot('single-pr-smart-merge');
    const oldHead = sha('a', 41145);
    const newHead = sha('b', 41145);
    const pr = makePr(41145, { head: oldHead });

    // Stale ledger row from an earlier tick: old head refused with merge-conflict.
    appendLedger(stateRoot, {
      at: '2026-12-01T06:50:00.000Z',
      mode: 'live',
      pr: 41145,
      head: oldHead,
      event: 'refused',
      cls: 'merge-conflict',
      why: 'gate refused this head: rc=3',
    });

    // Smart-merge pushes newHead and receipt is reused via patch-id/own-diff.
    const reusedReceipt: Receipt = {
      ...makeGreenReceipt(41145, newHead),
      reusedFrom: oldHead,
      reusedVia: 'own-diff',
    };
    const res = redecideSinglePr(
      {
        stateRoot,
        mode: 'live',
        receipt: (n, h) => (n === 41145 && h === newHead ? reusedReceipt : null),
        olderReceiptHead: () => oldHead,
        focused: () => ({ pass: 12, fail: 0 }),
        security: () => [],
        incremental: {
          mainSha: () => sha('m', 9),
          mainChangedFiles: () => new Set(),
          receiptFingerprint: (_n, h) => `green:${h.slice(0, 12)}`,
        },
      },
      { ...pr, head: newHead },
      { trigger: 'smart-merge-push', now: new Date('2026-12-01T07:11:00.000Z') },
    );

    expect(res.pr).toBe(41145);
    expect(res.head).toBe(newHead);
    expect(res.action).toBe('land');
    expect(res.why).toContain('event: smart-merge-push');
    // 출처: 내부 문서 `CONDUCTOR` — LAND-DECIDE-INCREMENTAL done-when (graph status update <= 3 min after push)
    expect(res.elapsedMs).toBeLessThan(180_000);

    // Exact projection `eln land graph status` uses on ledger.jsonl:
    const rows = readLedger(stateRoot).filter((r) => !r.synthetic);
    const latest = new Map<number, (typeof rows)[number]>();
    for (const r of rows) if (r.event === 'decision' || r.event === 'refused' || r.event === 'landed') latest.set(r.pr, r);
    expect(latest.get(41145)?.head).toBe(newHead);
    expect(latest.get(41145)?.event).toBe('decision');
    expect(latest.get(41145)?.action).toBe('land');

    // Cache also holds the fresh head entry so the next tick reuses it directly.
    const cached = readDecideCache(stateRoot).entries['41145'];
    expect(cached?.head).toBe(newHead);
    expect(cached?.action).toBe('land');
  });

  test('in-tick finisher refresh push triggers redecideSinglePr and corrupt cache recovers fail-safe', async () => {
    const stateRoot = makeRoot('finisher-and-corrupt');
    const oldHead = sha('a', 41256);
    const newHead = sha('c', 41256);
    const pr = makePr(41256, { head: oldHead });

    // Seed corrupt decide-cache.json to prove fail-safe recovery.
    mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
    writeFileSync(decideCachePath(stateRoot), '{not valid json!!!');

    // Seed sticky merge-conflict refusal on oldHead so finisher triggers `refresh`.
    appendLedger(stateRoot, {
      at: '2026-12-01T06:55:00.000Z',
      mode: 'live',
      pr: 41256,
      head: oldHead,
      event: 'refused',
      cls: 'merge-conflict',
      why: 'rc=3',
    });

    const tick = await tickLand({
      now: () => new Date('2026-12-01T07:12:00.000Z'),
      stateRoot,
      mode: 'live',
      slots: 1,
      listPrs: async () => [pr],
      prNow: async () => pr,
      receipt: (n, h) => (n === 41256 ? makeGreenReceipt(n, h) : null),
      olderReceiptHead: () => null,
      focused: () => ({ pass: 8, fail: 0 }),
      security: () => [],
      land: async () => ({ rc: 0, text: '' }),
      post: () => {},
      record: () => {},
      finisher: {
        launchPregate: () => ({ ok: true, pid: 12345 }),
        alive: () => false,
        refresh: () => ({ result: 'merged', newHead }),
      },
      incremental: {
        mainSha: () => sha('m', 3),
        mainChangedFiles: () => new Set(),
        receiptFingerprint: (_n, h) => `green:${h.slice(0, 12)}`,
      },
    });

    expect(tick.incremental?.evaluated).toBe(1);
    expect(tick.incremental?.singlePrRedecided).toBe(1);
    const rows = readLedger(stateRoot);
    const lastDecision = [...rows].reverse().find((r) => r.pr === 41256 && r.event === 'decision');
    expect(lastDecision?.head).toBe(newHead);
    expect(lastDecision?.action).toBe('land');
    expect(lastDecision?.why).toContain('event: finisher-refresh');

    // Setting a hold invalidates cache on the next tick via hold-changed.
    setHold(stateRoot, 41256, 'freeze check', 'JUD', new Date('2026-12-01T07:13:00.000Z'));
    const nextTick = await tickLand({
      now: () => new Date('2026-12-01T07:13:30.000Z'),
      stateRoot,
      mode: 'shadow',
      slots: 1,
      listPrs: async () => [{ ...pr, head: newHead }],
      prNow: async () => ({ ...pr, head: newHead }),
      receipt: (n, h) => makeGreenReceipt(n, h),
      olderReceiptHead: () => null,
      focused: () => ({ pass: 8, fail: 0 }),
      security: () => [],
      land: async () => ({ rc: 0, text: '' }),
      post: () => {},
      record: () => {},
      incremental: {
        mainSha: () => sha('m', 3),
        mainChangedFiles: () => new Set(),
        receiptFingerprint: (_n, h) => `green:${h.slice(0, 12)}`,
      },
    });
    expect(nextTick.incremental?.reasons['hold-changed']).toBe(1);
    expect(nextTick.decisions.find((d) => d.pr === 41256)?.action).toBe('hold');
  });

  test('buildIncrementalDecideDeps computes mainSha, mainChangedFiles, and detects new receipts / review files', () => {
    const dir = makeRoot('deps');
    const greenDir = join(dir, 'PREGATE-GREEN', '500-aaaaaaaaaaaa-sim');
    const reviewDir = join(dir, 'review-results');
    mkdirSync(greenDir, { recursive: true });
    mkdirSync(reviewDir, { recursive: true });
    const head = sha('a', 500);
    let hasGreen = false;

    const deps = buildIncrementalDecideDeps({
      repoCwd: dir,
      reviewDir,
      greenDirs: (pr) => (pr === 500 && hasGreen ? [greenDir] : []),
      redDirs: () => [],
      gitRun: (args) => {
        if (args[0] === 'rev-parse') return { status: 0, stdout: `${sha('f', 5)}\n` };
        if (args[0] === 'diff') return { status: 0, stdout: 'src/a.ts\nsrc/b.ts\n' };
        return { status: 1, stdout: '' };
      },
    });

    expect(deps.mainSha()).toBe(sha('f', 5));
    expect([...(deps.mainChangedFiles(sha('f', 4), sha('f', 5)) ?? [])]).toEqual(['src/a.ts', 'src/b.ts']);
    const fp1 = deps.receiptFingerprint(500, head);
    hasGreen = true;
    writeFileSync(join(greenDir, 'receipt.json'), '{}');
    const fp2 = deps.receiptFingerprint(500, head);
    expect(fp2).not.toBe(fp1);

    const hfp1 = deps.holdFingerprint!(500, head);
    writeFileSync(join(reviewDir, `jud-500-${head.slice(0, 12)}.json`), '{"verdict":"HOLD"}');
    const hfp2 = deps.holdFingerprint!(500, head);
    expect(hfp2).not.toBe(hfp1);
  });

  test('LAND-CAPACITY-AUTOSCALE ③: a review row of another PR leaves this PR clean · its own review dirties it (12-02: reused 0 of 286)', () => {
    const dir = makeRoot('review-fp');
    const reviewDir = join(dir, 'review-results');
    mkdirSync(reviewDir, { recursive: true });
    const h500 = sha('a', 500); const h501 = sha('b', 501);
    const reviews = new Map<string, unknown>();
    const deps = buildIncrementalDecideDeps({ repoCwd: dir, reviewDir, greenDirs: () => [], redDirs: () => [], gitRun: () => ({ status: 1, stdout: '' }),
      reviewOf: (pr, head) => reviews.get(`${pr}@${head}`) ?? null });
    const fp1 = deps.receiptFingerprint(500, h500);
    // the whole review ledger grows (another PR's review lands) — PR 500's review entry is unchanged
    reviews.set(`501@${h501}`, { verdict: 'pass', securityFindings: [] });
    writeFileSync(join(dir, 'review.jsonl'), '{"stage":"review"}\n');
    expect(deps.receiptFingerprint(500, h500)).toBe(fp1);
    // PR 500's own review arrives → dirty
    reviews.set(`500@${h500}`, { verdict: 'warn', securityFindings: [] });
    expect(deps.receiptFingerprint(500, h500)).not.toBe(fp1);
  });
});
