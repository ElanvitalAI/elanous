import { afterAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { planAutofix, redRaw } from './autofix.js';
import { readBook, runFinisher, type FinishBook, type FinishDeps } from './finisher.js';
import { classifyLandExit, decide, tickLand, type Facts, type LandDeps, type LedgerRow, type PrInfo, type Receipt } from './land-graph.js';
import { extractLandRefusalDeaths, extractLandRefusalDeathsWithRepairs } from './refusal-deaths.js';
import { isTransientPregateInfraFailure, redVerdict } from './red-receipt.js';
import { createBody, liveDeps, classifyDeath, type AutopsyRow } from '../loop-agent/bodies/autopsy.js';
import { withPolicies } from '../loop-agent/policy-context.js';
import { readGraphBody } from '../loop-agent/v3/graph-body.js';
import type { BodyCtx } from '../loop-agent/runtime.js';

test('a healed pregate merge conflict is not the prior cause of a subsequently closed PR', () => {
  const rows: LedgerRow[] = [
    { at: '2026-12-01T02:00:00Z', pr: 1, head: hx(1), mode: 'live', event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: merge-main=1' },
    { at: '2026-12-01T02:00:00Z', pr: 2, head: hx(2), mode: 'live', event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: changed-tsc=1' },
    { at: '2026-12-01T01:00:00Z', pr: 3, head: hx(3, 'b'), mode: 'live', event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: changed-tsc=1' },
    { at: '2026-12-01T02:00:00Z', pr: 3, head: hx(3), mode: 'live', event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: merge-main=1' },
  ];
  const result = extractLandRefusalDeathsWithRepairs(rows, Date.parse('2026-12-01T00:00:00Z'), classifyLandExit, [{ pr: 1, head: hx(1), result: 'repaired' }, { pr: 3, head: hx(3), result: 'repaired' }]);
  expect(result.lastRefusal.get(1)).toBeUndefined();
  expect(result.lastRefusal.get(2)).toBe('pregate-red');
  expect(result.lastRefusal.get(3)).toBe('pregate-red');
  expect(result.deaths.map(d => d.ref)).toEqual(['pr:2', 'pr:3']);
});

test('a repair before the pregate refusal does not heal the later refusal on the same head', () => {
  const head = hx(4);
  const rows: LedgerRow[] = [{ at: '2026-12-01T02:00:00Z', pr: 4, head, mode: 'live', event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: merge-main=1' }];
  const result = extractLandRefusalDeathsWithRepairs(rows, Date.parse('2026-12-01T00:00:00Z'), classifyLandExit,
    [{ pr: 4, head, result: 'repaired', at: '2026-12-01T01:00:00Z' }]);
  expect(result.lastRefusal.get(4)).toBe('pregate-red');
  expect(result.deaths.map(d => d.ref)).toEqual(['pr:4']);
  const invalidTimestamp = extractLandRefusalDeathsWithRepairs(rows, Date.parse('2026-12-01T00:00:00Z'), classifyLandExit,
    [{ pr: 4, head, result: 'repaired', at: 'not-a-time' }]);
  expect(invalidTimestamp.lastRefusal.get(4)).toBe('pregate-red');
  expect(invalidTimestamp.deaths.map(d => d.ref)).toEqual(['pr:4']);
});

test('only a subsequent smart merge heals a pregate refusal on the same head', () => {
  const head = hx(4);
  const refusal: LedgerRow = { at: '2026-12-01T02:00:00Z', pr: 4, head, mode: 'live', event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: merge-main=1' };
  const merge: LedgerRow = { at: '2026-12-01T01:00:00Z', pr: 4, head, mode: 'live', event: 'smart-merge', result: 'auto-merged' };
  const before = extractLandRefusalDeaths([merge, refusal], Date.parse('2026-12-01T00:00:00Z'), classifyLandExit);
  expect(before.lastRefusal.get(4)).toBe('pregate-red');
  expect(before.deaths.map(d => d.ref)).toEqual(['pr:4']);
  const after = extractLandRefusalDeaths([refusal, { ...merge, at: '2026-12-01T03:00:00Z' }], Date.parse('2026-12-01T00:00:00Z'), classifyLandExit);
  expect(after.lastRefusal.get(4)).toBeUndefined();
  expect(after.deaths).toEqual([]);
});

test('a repair after closure cannot erase the pregate refusal at closure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'autopsy-closed-repair-'));
  const oldPath = process.env.PATH;
  const oldRepo = process.env.GH_REPO;
  const pr = 5;
  const head = hx(pr);
  try {
    const land = join(root, 'land-graph');
    const bin = join(root, 'bin');
    mkdirSync(land, { recursive: true });
    mkdirSync(join(root, 'run-ledger'), { recursive: true });
    mkdirSync(bin, { recursive: true });
    const row: LedgerRow = { at: '2026-12-11T01:00:00Z', pr, head, mode: 'live', event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: merge-main=1' };
    writeFileSync(join(land, 'ledger.jsonl'), `${JSON.stringify(row)}\n`);
    writeFileSync(join(land, 'repair-lane.jsonl'), `${JSON.stringify({ at: '2026-12-11T03:00:00Z', pr, head, result: 'repaired' })}\n`);
    const prs = [{ number: pr, closedAt: '2026-12-11T02:00:00Z', mergedAt: null, title: '', body: '', comments: [] }];
    writeFileSync(join(bin, 'gh'), `#!/usr/bin/env bun\nprocess.stdout.write(${JSON.stringify(JSON.stringify(prs))});\n`, { mode: 0o755 });
    process.env.PATH = `${bin}${delimiter}${oldPath ?? ''}`;
    process.env.GH_REPO = 'simulation/test';
    const card = readGraphBody('autopsy-agent').card;
    const found = await withPolicies(card.policies, async () => liveDeps(root).deaths(new Date('2026-12-11T04:00:00Z')).deaths.find(d => d.id === `pr:${pr}`));
    expect(found).toBeDefined();
    expect(classifyDeath(found!)).toEqual({ cls: 'pr:refused-then-closed:pregate-red', basis: 'structured' });
  } finally {
    if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
    if (oldRepo === undefined) delete process.env.GH_REPO; else process.env.GH_REPO = oldRepo;
    rmSync(root, { recursive: true, force: true });
  }
});

test('repeated closed pregate refusals produce an actionable investigation cell', async () => {
  const card = readGraphBody('autopsy-agent').card;
  const now = new Date('2026-12-11T00:00:00Z');
  const cls = 'pr:refused-then-closed:pregate-red';
  const rows: AutopsyRow[] = Array.from({ length: card.policies!.cell_repeat! }, (_, i) => ({ id: `pr:${i}`, at: now.toISOString(), kind: 'pr-closed', ref: `pr:${i}`, cls, basis: 'structured' }));
  let bodyText = '';
  const body = createBody({ stateRoot: ORG_DIR, card }, {
    deaths: () => ({ deaths: [], unknown: [] }), rows: () => rows, record: () => {}, cells: () => [],
    openCell: (_id, _title, body) => { bodyText = body; return { ok: true, line: 'opened' }; }, recordCell: () => {},
  });
  await withPolicies(card.policies, async () => {
    const ctx = { now, card } as BodyCtx;
    const obs = await body.observe(ctx);
    const result = await body.actions['open-cell']!.run(`cls:${cls}`, { ...ctx, obs, by: card.address });
    expect(result.ok).toBe(true);
  });
  expect(bodyText).toContain('실패 단계');
  expect(bodyText).toContain('영수증');
});

const ORG_DIR = mkdtempSync(join(tmpdir(), 'autopsy-prered-org-'));
const ORG = join(ORG_DIR, 'federation.yaml');
writeFileSync(ORG, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
afterAll(() => rmSync(ORG_DIR, { recursive: true, force: true }));

const hx = (n: number, c = 'a') => `${String(n).padStart(6, '0')}${c.repeat(34)}`;
const mk = (n: number, o: Partial<PrInfo> = {}): PrInfo => ({
  number: n,
  head: hx(n),
  base: 'main',
  draft: false,
  state: 'OPEN',
  title: `pr ${n}`,
  author: 'HAND-AGY-3',
  files: [`src/f${n}.ts`],
  headRef: `b${n}`,
  createdAt: '2026-12-01T00:00:00Z',
  ...o,
});
const rc = (pr: number, head: string, o: Partial<Receipt> = {}): Receipt => ({
  dir: `/r/${pr}-${head.slice(0, 12)}-host1`,
  head,
  host: 'host1',
  focused: [`src/f${pr}.test.ts`],
  rawDir: '',
  focusedExit: 0,
  ...o,
});

function writeTar(dir: string, entries: Record<string, string>): void {
  const stage = mkdtempSync(join(tmpdir(), 'autopsy-tar-stage-'));
  try {
    const names = Object.keys(entries);
    for (const [name, content] of Object.entries(entries)) writeFileSync(join(stage, name), content);
    const r = spawnSync('tar', ['cf', join(dir, 'red.tar'), ...names], {
      cwd: stage,
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    });
    if (r.status !== 0) throw new Error(`tar failed: ${String(r.stderr)}`);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

describe('AUTOPSY-LAND-PREGATE-RED ① — redRaw reads sibling timestamped <dir>-<HHMMSS>/red.tar', () => {
  test('reads rules-and-ratchets.raw from newest sibling timestamped red.tar and parses NUMGUARD', () => {
    const root = mkdtempSync(join(tmpdir(), 'autopsy-redraw-'));
    try {
      const baseDir = join(root, '41275-f3d2781e53a2-host1');
      const olderSibling = join(root, '41275-f3d2781e53a2-host1-114000');
      const newerSibling = join(root, '41275-f3d2781e53a2-host1-114659');
      const otherHost = join(root, '41275-f3d2781e53a2-host2-115959');
      mkdirSync(baseDir);
      mkdirSync(olderSibling);
      mkdirSync(newerSibling);
      mkdirSync(otherHost);
      writeFileSync(join(baseDir, 'receipt.json'), '{}');

      const olderRaw = '+ [\n+   "numeric-bound: const oldVal = 3;",\n+ ]\n(fail) NUMGUARD — diff 상한과 src/apps/scripts/test 전체 예외 원장을 검사한다 [10ms]\n';
      const newerRaw = '+ [\n+   "numeric-bound: const maxRetries = 4;",\n+ ]\n(fail) NUMGUARD — diff 상한과 src/apps/scripts/test 전체 예외 원장을 검사한다 [12ms]\n';
      writeTar(olderSibling, { 'rules-and-ratchets.raw': olderRaw });
      writeTar(newerSibling, { 'rules-and-ratchets.raw': newerRaw });
      writeTar(otherHost, { 'rules-and-ratchets.raw': 'wrong host' });

      utimesSync(olderSibling, new Date('2026-12-01T02:40:00Z'), new Date('2026-12-01T02:40:00Z'));
      utimesSync(newerSibling, new Date('2026-12-01T02:46:59Z'), new Date('2026-12-01T02:46:59Z'));

      const raw = redRaw(baseDir, 'rules-and-ratchets');
      expect(raw).toBe(newerRaw);
      expect(planAutofix([{ step: 'rules-and-ratchets', text: raw }])).toEqual({
        items: [{ kind: 'numguard', text: 'const maxRetries = 4;' }],
        semantic: [],
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('finisher retries a legacy raw-log-unreadable autofix row once, then caches archiveChecked failures', () => {
    const pr = mk(41275);
    const red = { dir: '/r/41275', failed: [{ name: 'rules-and-ratchets', exit: 1 }] };
    const book: FinishBook = {
      jobs: {
        [`41275@${pr.head}#autofix`]: {
          pr: 41275,
          head: pr.head,
          kind: 'autofix',
          state: 'failed',
          at: '2026-12-01T03:00:00Z',
          why: 'not mechanical: rules-and-ratchets: raw log unreadable',
        },
      },
    };
    let calls = 0;
    const baseDeps: FinishDeps = {
      now: () => new Date('2026-12-01T08:00:00Z'),
      launchPregate: () => ({ ok: true }),
      alive: () => false,
      hasReceipt: () => null,
      refresh: () => ({ result: 'error' }),
      autofix: () => {
        calls++;
        return { result: 'semantic', why: 'rules-and-ratchets: raw log unreadable' };
      },
    };
    const first = runFinisher(book, [{ pr, kind: 'autofix', red }], baseDeps, true);
    expect(calls).toBe(1);
    expect(first[0]?.cached).toBeUndefined();
    expect(book.jobs[`41275@${pr.head}#autofix`]?.archiveChecked).toBe(true);

    // Second tick stays cached (no infinite loop when archive is truly absent).
    const second = runFinisher(book, [{ pr, kind: 'autofix', red }], baseDeps, true);
    expect(calls).toBe(1);
    expect(second[0]?.cached).toBe(true);
  });
});

describe('AUTOPSY-LAND-PREGATE-RED ② — merge-main RED classifies as merge-conflict (not pregate-red)', () => {
  test('redVerdict and decide route merge-main-only RED to merge-conflict and finisher refresh', async () => {
    const pr = mk(41276);
    const receipt = rc(41276, pr.head, { red: { failed: [{ name: 'merge-main', exit: 1 }], failure: 'MAIN_MERGE_CONFLICT' } });
    expect(redVerdict(receipt)).toEqual({ kind: 'merge-conflict', tscTimeout: false, focusedRed: false, other: [] });

    const facts: Facts = {
      org: { path: ORG },
      pr,
      receipt,
      olderReceiptHead: null,
      focused: 'unreadable',
      hold: null,
      security: [],
      landedBefore: false,
    };
    const dec = decide(facts);
    expect([dec.action, dec.cls]).toEqual(['refuse', 'merge-conflict']);

    // Mixed merge-main + rules-and-ratchets still stays fail-closed pregate-red.
    const mixed = rc(41276, pr.head, {
      red: { failed: [{ name: 'merge-main', exit: 1 }, { name: 'rules-and-ratchets', exit: 1 }] },
    });
    expect(redVerdict(mixed)?.kind).toBe('other');

    const root = mkdtempSync(join(tmpdir(), 'autopsy-mm-tick-'));
    try {
      const refreshed: number[] = [];
      const posts: string[] = [];
      const d: LandDeps = {
        now: () => new Date('2026-12-01T08:00:00Z'),
        stateRoot: root,
        mode: 'live',
        slots: 2,
        org: { path: ORG },
        listPrs: async () => [pr],
        prNow: async () => pr,
        receipt: () => receipt,
        olderReceiptHead: () => null,
        focused: () => 'unreadable',
        security: () => [],
        land: async () => ({ rc: 0, text: '' }),
        post: (to, body) => { posts.push(`${to} ${body}`); },
        record: () => {},
        finisher: {
          launchPregate: () => ({ ok: true }),
          alive: () => false,
          refresh: p => { refreshed.push(p.number); return { result: 'merged', newHead: hx(41276, 'b') }; },
        },
      };
      const tick = await tickLand(d);
      expect(tick.decisions[0]).toMatchObject({ action: 'refuse', cls: 'merge-conflict', next: { owner: 'land-graph', action: 'finisher refresh' } });
      expect(refreshed).toEqual([41276]);
      expect(posts).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('AUTOPSY-LAND-PREGATE-RED ③ — zero-step transient launcher crashes retry pregate (not sticky pregate-red)', () => {
  test('launcher-exit-before-dispatch and SOURCE_MUTATED_DURING_GATE trigger one pregate-retry on another host', async () => {
    expect(isTransientPregateInfraFailure('launcher-exit-before-dispatch')).toBe(true);
    expect(isTransientPregateInfraFailure('SOURCE_MUTATED_DURING_GATE')).toBe(true);
    expect(isTransientPregateInfraFailure('ISOLATION_DELTA_RED')).toBe(false);

    const pr = mk(41275);
    const receipt = rc(41275, pr.head, { red: { failed: [], failure: 'launcher-exit-before-dispatch' } });
    expect(redVerdict(receipt)).toEqual({ kind: 'launcher-infra', tscTimeout: false, focusedRed: false, other: [] });

    const root = mkdtempSync(join(tmpdir(), 'autopsy-infra-tick-'));
    try {
      const launched: Array<{ pr: number; avoid?: string }> = [];
      const posts: string[] = [];
      const d: LandDeps = {
        now: () => new Date('2026-12-01T08:00:00Z'),
        stateRoot: root,
        mode: 'live',
        slots: 2,
        org: { path: ORG },
        listPrs: async () => [pr],
        prNow: async () => pr,
        receipt: () => receipt,
        olderReceiptHead: () => null,
        focused: () => 'unreadable',
        security: () => [],
        land: async () => ({ rc: 0, text: '' }),
        post: (to, body) => { posts.push(`${to} ${body}`); },
        record: () => {},
        finisher: {
          launchPregate: (p, o) => {
            launched.push({ pr: p.number, ...(o?.avoidHost ? { avoid: o.avoidHost } : {}) });
            return { ok: true, pid: 123 };
          },
          alive: () => false,
          refresh: () => ({ result: 'error' }),
        },
      };
      const t1 = await tickLand(d);
      expect(t1.decisions[0]).toMatchObject({ action: 'wait', cls: 'no-receipt', next: { owner: 'land-graph', action: 'finisher pregate' } });
      expect(launched).toEqual([{ pr: 41275, avoid: 'host1' }]);
      expect(posts).toEqual([]);

      // Next tick settles the retry once and does not launch infinitely.
      await tickLand(d);
      expect(launched).toHaveLength(1);
      expect(readBook(root).jobs[`41275@${pr.head}`]?.state).toBe('failed');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('AUTOPSY-LAND-PREGATE-RED ④ — extractLandRefusalDeaths filters misclassified historical pregate-red rows', () => {
  test('skips healed merge-main pregate-red rows and transient launcher crashes while keeping unlanded/real pregate-red', () => {
    const since = Date.parse('2026-12-01T00:00:00Z');
    const rows: LedgerRow[] = [
      // Legacy merge-main pregate-red that later landed → skipped (healed merge-conflict)
      { at: '2026-12-01T02:42:15Z', pr: 41276, head: hx(41276, 'a'), mode: 'live', event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: merge-main=1' },
      { at: '2026-12-01T03:00:00Z', pr: 41276, head: hx(41276, 'b'), mode: 'live', event: 'landed', why: 'ok' },
      // Legacy merge-main pregate-red still unlanded → retained
      { at: '2026-12-01T03:50:36Z', pr: 41243, head: hx(41243, 'a'), mode: 'live', event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: merge-main=1' },
      // Transient launcher crashes → ignored
      { at: '2026-12-01T06:48:19Z', pr: 41275, head: hx(41275, 'a'), mode: 'live', event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: no failed step recorded (launcher-exit-before-dispatch)' },
      { at: '2026-12-01T06:49:19Z', pr: 41279, head: hx(41279, 'a'), mode: 'live', event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: no failed step recorded (SOURCE_MUTATED_DURING_GATE)' },
      // Genuine changed-tsc pregate-red → retained as pregate-red
      { at: '2026-12-01T04:54:19Z', pr: 41292, head: hx(41292, 'a'), mode: 'live', event: 'decision', action: 'refuse', cls: 'pregate-red', why: 'pregate RED: changed-tsc=1' },
    ];
    const { deaths } = extractLandRefusalDeaths(rows, since, classifyLandExit);
    expect(deaths.map(d => [d.ref, d.cls])).toEqual([
      ['pr:41243', 'pregate-red'],
      ['pr:41292', 'pregate-red'],
    ]);
  });
});
