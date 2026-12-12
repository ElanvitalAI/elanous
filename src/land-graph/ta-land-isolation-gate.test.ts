import { describe, expect, test } from 'bun:test';
import { scanHardcodeCandidates } from '../../scripts/ci-isolation-hardcode-gate.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolveAlwaysRatchetTests } from '../../scripts/ratchets/always-ratchets.js';
import { appendLedger, classifyLandExit, readLedger, stickyRefusal, tickLand, type LandDeps, type LedgerRow, type PrInfo, type Receipt } from './land-graph.js';
import { extractLandRefusalDeaths } from './refusal-deaths.js';
import { isolationCause, legacyIsolationUnmeasured } from './red-receipt.js';

const REPO = resolve(import.meta.dir, '../..');
const ORG = join(mkdtempSync(join(tmpdir(), 'tig-org-')), 'federation.yaml');
writeFileSync(ORG, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
const hx = (n: number, c = 'a') => `${String(n).padStart(6, '0')}${c.repeat(34)}`;
const mk = (n: number, o: Partial<PrInfo> = {}): PrInfo => ({ number: n, head: hx(n), base: 'main', draft: false, state: 'OPEN', title: `pr ${n}`, author: 'UX', files: [`src/f${n}.ts`], headRef: `b${n}`, createdAt: '2026-12-01T10:00:00Z', ...o });
const rc = (pr: number, head: string): Receipt => ({ dir: `/r/${pr}-${head.slice(0, 12)}-minim5`, head, host: 'minim5', focused: [`src/f${pr}.test.ts`], rawDir: '', focusedExit: 0 });

describe('TA-LAND-LAND-ISOLATION-GATE upstream fixes', () => {
  test('block comment examples do not block land while real code still does', () => {
    const source = [
      '/*',
      "join(homedir(), '.elanous');",
      '*/',
      "const real = join(homedir(), '.elanous');",
    ].join('\n');
    expect(scanHardcodeCandidates(source)).toEqual([
      { lineNumber: 4, line: "const real = join(homedir(), '.elanous');" },
    ]);
  });
  test('code after a block comment closing marker is checked', () => {
    expect(scanHardcodeCandidates("/* example\n*/ const real = join(homedir(), '.elanous');")).toEqual([
      { lineNumber: 2, line: "*/ const real = join(homedir(), '.elanous');" },
    ]);
  });

  test('a multiline block comment beginning after code is ignored', () => {
    expect(scanHardcodeCandidates("const x = 1; /*\njoin(homedir(), '.elanous');\n*/")).toEqual([]);
  });

  test('a block-comment marker in a template does not hide later code', () => {
    const source = [
      'const text = `',
      '/*',
      '`;',
      "const real = join(homedir(), '.elanous');",
    ].join('\n');
    expect(scanHardcodeCandidates(source)).toEqual([
      { lineNumber: 4, line: "const real = join(homedir(), '.elanous');" },
    ]);
  });

  test('comments do not create aliases and code following a block still counts', () => {
    const source = [
      '/*',
      'const home = homedir();',
      '*/',
      "const safe = join(home, '.elanous');",
      "const real = join(homedir(), '.elanous');",
    ].join('\n');
    expect(scanHardcodeCandidates(source)).toEqual([
      { lineNumber: 5, line: "const real = join(homedir(), '.elanous');" },
    ]);
  });

  test('always-ratchets shifts ci-isolation-hardcode-gate.test.ts left into pregate --light rules-and-ratchets', () => {
    const tests = resolveAlwaysRatchetTests(REPO);
    expect(tests).toContain('scripts/ci-isolation-hardcode-gate.test.ts');
  });

  test('classifyLandExit / isolationCause separates unmeasured rc=2 from real rc=1 and preserves offending path', () => {
    expect(classifyLandExit(9, 'isolation-merge-check: merge conflict(merge-tree) — 측정 불가\nSTOP isolation-gate rc=2 (전체 트리 검사 — pr land 와 같은 검사)')).toBe('gh-error');
    const rc1Text = [
      '✗ isolation-gate FAIL on merge result — STOP',
      '  src/machines/my-machines.ts: 0 → 1 (+1 신규 하드코딩 · 후보 1줄, baseline 초과 1줄)',
      '    - line 96: const root = stateRoot ? resolve(stateRoot) : join(homedir(), ".elanous");',
      'STOP isolation-gate rc=1 (전체 트리 검사 — pr land 와 같은 검사)',
    ].join('\n');
    expect(classifyLandExit(9, rc1Text)).toBe('isolation-gate');
    expect(isolationCause(rc1Text)).toBe(' · src/machines/my-machines.ts: 0 → 1 (+1 신규 하드코딩 · 후보 1줄, baseline 초과 1줄)');

    expect(legacyIsolationUnmeasured('isolation-gate', 'STOP isolation-gate rc=2 (전체 트리 검사 — pr land 와 같은 검사)')).toBe(true);
    expect(legacyIsolationUnmeasured('isolation-gate', 'gate refused this head: STOP isolation-gate rc=2 (전체 트리 검사 — pr land 와 같은 검사)')).toBe(true);
    expect(legacyIsolationUnmeasured('isolation-gate', 'STOP isolation-gate rc=1 (전체 트리 검사 — pr land 와 같은 검사)')).toBe(false);
  });

  test('tickLand treats unmeasured rc=2 as non-sticky retryable, unsticks legacy rc=2, and surfaces offending path on rc=1', async () => {
    const s = mkdtempSync(join(tmpdir(), 'tig-tick-'));
    try {
      const pr41559 = mk(41559);
      const pr41515 = mk(41515);
      // Seed legacy rc=2 row (#41559 shape) — must NOT keep sticking
      appendLedger(s, {
        at: '2026-12-01T16:14:34Z', pr: pr41559.number, head: pr41559.head, mode: 'live',
        event: 'refused', cls: 'isolation-gate', why: 'STOP isolation-gate rc=2 (전체 트리 검사 — pr land 와 같은 검사)',
      });
      expect(stickyRefusal([
        { at: '2026-12-01T16:14:34Z', pr: pr41559.number, head: pr41559.head, mode: 'live', event: 'refused', cls: 'isolation-gate', why: 'STOP isolation-gate rc=2 (전체 트리 검사 — pr land 와 같은 검사)' },
      ], pr41559.number, pr41559.head, 'ctx').binding).toBeUndefined();

      let landed41559 = false;
      const cards: Array<[string | string[], string]> = [];
      const d: LandDeps = {
        now: () => new Date('2026-12-02T04:00:00Z'), stateRoot: s, mode: 'live', slots: 2, org: { path: ORG },
        listPrs: async () => [pr41559, pr41515],
        prNow: async (n) => ({ ...(n === 41559 ? pr41559 : pr41515), state: n === 41559 && landed41559 ? 'MERGED' : 'OPEN' }),
        receipt: (n, h) => rc(n, h), olderReceiptHead: () => null, focused: () => ({ pass: 3, fail: 0 }), security: () => [],
        staleRevert: () => ({ ok: true }),
        land: async (p) => {
          if (p.number === 41559) { landed41559 = true; return { rc: 0, text: '' }; }
          return {
            rc: 9,
            text: [
              '  src/machines/my-machines.ts: 0 → 1 (+1 신규 하드코딩 · 후보 1줄, baseline 초과 1줄)',
              'STOP isolation-gate rc=1 (전체 트리 검사 — pr land 와 같은 검사)',
            ].join('\n'),
          };
        },
        post: (to, body) => cards.push([to, body]), record: () => {},
      };
      const t = await tickLand(d);
      expect(t.landed).toEqual([41559]);
      const refused41515 = readLedger(s).find((r) => r.pr === 41515 && r.event === 'refused');
      expect(refused41515?.cls).toBe('isolation-gate');
      expect(refused41515?.why).toContain('src/machines/my-machines.ts');
      expect(cards.some(([, body]) => body.includes('#41515') && body.includes('src/machines/my-machines.ts'))).toBe(true);
    } finally {
      rmSync(s, { recursive: true, force: true });
    }
  });

  test('extractLandRefusalDeaths ignores legacy unmeasured STOP isolation-gate rc=2 rows while keeping rc=1 deaths', () => {
    const since = Date.parse('2026-12-01T00:00:00Z');
    const rows: LedgerRow[] = [
      { at: '2026-12-01T16:14:34Z', pr: 41559, head: hx(41559), mode: 'live', event: 'refused', cls: 'isolation-gate', why: 'STOP isolation-gate rc=2 (전체 트리 검사 — pr land 와 같은 검사)' },
      { at: '2026-12-01T16:58:43Z', pr: 41559, head: hx(41559), mode: 'live', event: 'decision', action: 'refuse', cls: 'isolation-gate', why: 'gate refused this head: STOP isolation-gate rc=2 (전체 트리 검사 — pr land 와 같은 검사)' },
      { at: '2026-12-01T21:38:53Z', pr: 41515, head: hx(41515), mode: 'live', event: 'refused', cls: 'isolation-gate', why: 'STOP isolation-gate rc=1 (전체 트리 검사 — pr land 와 같은 검사)' },
    ];
    const { deaths } = extractLandRefusalDeaths(rows, since, classifyLandExit);
    expect(deaths.map((d) => [d.ref, d.cls])).toEqual([['pr:41515', 'isolation-gate']]);
  });
});
