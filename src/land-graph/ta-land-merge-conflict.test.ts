import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { detectStaleBaseRevert } from '../land-guard/stale-base-revert.js';
import { appendLedger, classifyLandExit, stickyRefusal, tickLand, type LandDeps, type LedgerRow, type PrInfo, type Receipt } from './land-graph.js';
import { extractLandRefusalDeaths, guardErrorClass, legacyGuardError } from './red-receipt.js';
import { mergeYamlFlowMapLine, resolveFileStructurally } from '../kit/smart-merge/conflict-ladder.js';
import { validStructured } from '../kit/smart-merge/structured-merge.js';

const ORG = join(mkdtempSync(join(tmpdir(), 'tmc-org-')), 'federation.yaml');
writeFileSync(ORG, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
const hx = (n: number, c = 'a') => `${String(n).padStart(6, '0')}${c.repeat(34)}`;
const mk = (n: number, o: Partial<PrInfo> = {}): PrInfo => ({ number: n, head: hx(n), base: 'main', draft: false, state: 'OPEN', title: `pr ${n}`, author: 'UX', files: [`src/f${n}.ts`], headRef: `b${n}`, createdAt: '2026-11-30T05:00:00Z', ...o });
const rc = (pr: number, head: string): Receipt => ({ dir: `/r/${pr}-${head.slice(0, 12)}-lanehost`, head, host: 'lanehost', focused: [`src/f${pr}.test.ts`], rawDir: '', focusedExit: 0 });

describe('TA-LAND-LAND-MERGE-CONFLICT upstream fixes', () => {
  test('legacy unconfirmed merge-conflict guard errors no longer stick in stickyRefusal or tickLand', async () => {
    const legacyWhy = `guard error: Error: git merge-tree --write-tree ${'a'.repeat(40)} ${'b'.repeat(40)} failed: `;
    const confirmedWhy = `guard error: Error: git merge-tree --write-tree ${'a'.repeat(40)} ${'b'.repeat(40)} failed: exit=1 signal=none conflicts=src/x.ts stdout="CONFLICT" stderr=""`;
    expect(legacyGuardError('merge-conflict', legacyWhy)).toBe(true);
    expect(legacyGuardError('merge-conflict', `gate refused this head: ${legacyWhy}`)).toBe(true);
    expect(legacyGuardError('merge-conflict', confirmedWhy)).toBe(false);
    expect(legacyGuardError('merge-conflict', 'STOP merge rc=1')).toBe(false);

    const s = mkdtempSync(join(tmpdir(), 'tmc-tick-'));
    try {
      const legacyPr = mk(40688);
      const confirmedPr = mk(41029);
      appendLedger(s, { at: '2026-11-29T16:42:09Z', pr: legacyPr.number, head: legacyPr.head, mode: 'live', event: 'refused', cls: 'merge-conflict', why: legacyWhy });
      appendLedger(s, { at: '2026-11-30T13:46:08Z', pr: confirmedPr.number, head: confirmedPr.head, mode: 'live', event: 'refused', cls: 'merge-conflict', why: confirmedWhy });
      expect(stickyRefusal([
        { at: '2026-11-29T16:42:09Z', pr: legacyPr.number, head: legacyPr.head, mode: 'live', event: 'refused', cls: 'merge-conflict', why: legacyWhy },
      ], legacyPr.number, legacyPr.head, 'ctx').binding).toBeUndefined();
      expect(stickyRefusal([
        { at: '2026-11-30T13:46:08Z', pr: confirmedPr.number, head: confirmedPr.head, mode: 'live', event: 'refused', cls: 'merge-conflict', why: confirmedWhy },
      ], confirmedPr.number, confirmedPr.head, 'ctx').binding?.cls).toBe('merge-conflict');

      const landed: number[] = [];
      const d: LandDeps = {
        now: () => new Date('2026-11-30T19:00:00Z'), stateRoot: s, mode: 'live', slots: 2, org: { path: ORG },
        listPrs: async () => [legacyPr, confirmedPr],
        prNow: async (n) => ({ ...[legacyPr, confirmedPr].find((p) => p.number === n)!, state: landed.includes(n) ? 'MERGED' : 'OPEN' }),
        receipt: (n, h) => rc(n, h), olderReceiptHead: () => null, focused: () => ({ pass: 3, fail: 0 }), security: () => [],
        staleRevert: () => ({ ok: true }),
        land: async (pr) => { landed.push(pr.number); return { rc: 0, text: '' }; },
        post: () => {}, record: () => {},
      };
      const t = await tickLand(d);
      expect(t.landed).toEqual([40688]);
      expect(t.decisions.find((x) => x.pr === 41029)).toMatchObject({ action: 'refuse', cls: 'merge-conflict' });
    } finally {
      rmSync(s, { recursive: true, force: true });
    }
  });

  test('detectStaleBaseRevert surfaces conflict paths inside the first 200 chars of guard error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tmc-mt-'));
    const run = (...args: string[]) => {
      const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    try {
      run('init', '-q'); run('config', 'user.email', 't@example.invalid'); run('config', 'user.name', 'T');
      writeFileSync(join(dir, 'graphs-policy.yaml'), 'key: base\n');
      run('add', '.'); run('commit', '-qm', 'base');
      run('branch', 'side');
      writeFileSync(join(dir, 'graphs-policy.yaml'), 'key: main\n');
      run('commit', '-qam', 'main');
      const main = run('rev-parse', 'HEAD');
      run('checkout', '-q', 'side');
      writeFileSync(join(dir, 'graphs-policy.yaml'), 'key: side\n');
      run('commit', '-qam', 'side');
      const head = run('rev-parse', 'HEAD');
      let msg = '';
      try { detectStaleBaseRevert(dir, main, head); } catch (e) { msg = `guard error: ${String(e)}`; }
      expect(guardErrorClass(msg)).toBe('merge-conflict');
      expect(msg.slice(0, 200)).toContain('conflicts=graphs-policy.yaml');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('extractLandRefusalDeaths ignores legacy unconfirmed guard errors and finisher-healed landed PRs, while keeping unlanded real conflicts', () => {
    const since = Date.parse('2026-11-29T00:00:00Z');
    const legacyWhy = `guard error: Error: git merge-tree --write-tree ${'a'.repeat(40)} ${'b'.repeat(40)} failed: `;
    const confirmedWhy = `guard error: Error: git merge-tree --write-tree ${'a'.repeat(40)} ${'b'.repeat(40)} failed: exit=1 signal=none conflicts=graphs/policies/liaison-map.yaml stdout="CONFLICT" stderr=""`;
    const rows: LedgerRow[] = [
      // Legacy empty-stderr guard error → ignored
      { at: '2026-11-29T16:42:09Z', pr: 40688, head: hx(40688), mode: 'live', event: 'refused', cls: 'merge-conflict', why: legacyWhy },
      // Confirmed merge-conflict that was auto-healed & landed 2 minutes later → ignored
      { at: '2026-11-29T22:58:20Z', pr: 40929, head: hx(40929, 'a'), mode: 'live', event: 'refused', cls: 'merge-conflict', why: confirmedWhy },
      { at: '2026-11-29T23:05:00Z', pr: 40929, head: hx(40929, 'b'), mode: 'live', event: 'landed', why: 'ok' },
      // Confirmed merge-conflict that stayed unlanded → counted as real death
      { at: '2026-11-30T13:46:08Z', pr: 41029, head: hx(41029), mode: 'live', event: 'refused', cls: 'merge-conflict', why: confirmedWhy },
      // Non-conflict refusal even if later landed still counted (e.g. tsc)
      { at: '2026-11-30T14:00:00Z', pr: 41031, head: hx(41031), mode: 'live', event: 'refused', cls: 'tsc', why: 'STOP tsc' },
    ];
    const { deaths } = extractLandRefusalDeaths(rows, since, classifyLandExit);
    expect(deaths.map((d) => [d.ref, d.cls])).toEqual([
      ['pr:41029', 'merge-conflict'],
      ['pr:41031', 'tsc'],
    ]);
    // Empty input boundary
    expect(extractLandRefusalDeaths([], since, classifyLandExit).deaths).toEqual([]);
  });

  test('smart-merge conflict ladder resolves disjoint YAML flow-map edits (liaison-map.yaml #41029/#41030) and fails closed on conflicting keys', () => {
    const base = "    - { stage: 구현,     kpi: hand_utilization,             sign: '+', measure: blockedHands,   want: { at_most: 0 } }";
    const ours = "    - { stage: 구현,     owner: GUARDIAN,      kpi: hand_utilization,             sign: '+', measure: blockedHands,   want: { at_most: 0 } }";
    const theirs = "    - { stage: 구현,     kpi: re_success_ratio,             sign: '+', measure: null,           want: null }   # A = RUN-DOCTOR";
    const merged = mergeYamlFlowMapLine(base, ours, theirs);
    expect(merged).not.toBeNull();
    expect(merged).toContain('owner: GUARDIAN');
    expect(merged).toContain('kpi: re_success_ratio');
    expect(merged).toContain('# A = RUN-DOCTOR');

    const diff3 = [
      'stages:',
      '<<<<<<< ours',
      "    - { stage: 공급,     owner: BRD,           kpi: ready_cells,                  sign: '+', measure: readyCells }",
      ours,
      '||||||| base',
      "    - { stage: 공급,     kpi: ready_cells,                  sign: '+', measure: readyCells }",
      base,
      '=======',
      "    - { stage: 공급,     kpi: ready_cells,                  sign: '+', measure: readyCells }",
      theirs,
      '>>>>>>> theirs',
      '',
    ].join('\n');
    const resolved = resolveFileStructurally('graphs/policies/liaison-map.yaml', diff3)!;
    expect(resolved.left).toHaveLength(0);
    expect(resolved.rules).toEqual(['yaml-flow-map']);
    expect(validStructured('graphs/policies/liaison-map.yaml', resolved.text)).toBe(true);

    // Same key edited differently by both sides → fail closed (null / conflict preserved)
    const conflictTheirs = "    - { stage: 구현,     owner: OP,            kpi: hand_utilization,             sign: '+', measure: blockedHands,   want: { at_most: 0 } }";
    expect(mergeYamlFlowMapLine(base, ours, conflictTheirs)).toBeNull();
  });
});
