// SIM-WORLD supervisors · TA-LAND-LAND-ISOLATION-GATE (0.4.3 P2 · E4 verification)
// Proves upstream land:isolation-gate structural fixes across seeds 1..5 on both engines:
//   1. Shifts scripts/ci-isolation-hardcode-gate.test.ts left into always-ratchets (pregate --light).
//   2. Injects the 4 repeated historical cases (pr:41267, pr:41515, pr:41559, pr:41515), unsticks
//      unmeasured STOP isolation-gate rc=2 rows, lands cleanly on retry, and leaves 0 repeat deaths.
//   3. Failure path: injects genuine rc=1 isolation-gate recurrences -> records refusal deaths &
//      preserves the offending path in the ledger and author fix notification.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { resolveAlwaysRatchetTests } from '../../../../scripts/ratchets/always-ratchets.js';
import {
  appendLedger,
  classifyLandExit,
  readLedger,
  stickyRefusal,
  tickLand,
  type LandDeps,
  type LedgerRow,
  type PrInfo,
  type Receipt,
} from '../../../land-graph/land-graph.js';
import { extractLandRefusalDeaths } from '../../../land-graph/refusal-deaths.js';
import { classifyIsolationExit, isolationCause, legacyIsolationUnmeasured } from '../../../land-graph/red-receipt.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const makeHead = (pr: number, seed: number, tag: string): string =>
  `${String(pr).padStart(6, '0')}${String(seed).padStart(2, '0')}${tag.repeat(32)}`.slice(0, 40);

const makePr = (number: number, head: string): PrInfo => ({
  number,
  head,
  base: 'main',
  draft: false,
  state: 'OPEN',
  title: `pr ${number}`,
  author: 'TC',
  files: [`src/f${number}.ts`],
  headRef: `b${number}`,
  createdAt: '2026-12-01T10:00:00Z',
});

const makeReceipt = (pr: number, head: string): Receipt => ({
  dir: `/r/${pr}-${head.slice(0, 12)}-sim`,
  head,
  host: 'sim-host',
  focused: [`src/f${pr}.test.ts`],
  rawDir: '',
  focusedExit: 0,
});

async function sceneTaLandIsolationGate(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const ratchets = resolveAlwaysRatchetTests(REPO);
  if (!ratchets.includes('scripts/ci-isolation-hardcode-gate.test.ts')) {
    return fail('shift-left-missing', `always-ratchets missing ci-isolation-hardcode-gate.test.ts: ${JSON.stringify(ratchets)}`);
  }

  const rc2Raw = 'isolation-merge-check: merge conflict(merge-tree) — 측정 불가\nSTOP isolation-gate rc=2 (전체 트리 검사 — pr land 와 같은 검사)';
  if (classifyIsolationExit(rc2Raw) !== 'gh-error' || classifyLandExit(9, rc2Raw) !== 'gh-error') {
    return fail('rc2-misclassified', 'expected STOP isolation-gate rc=2 -> gh-error');
  }

  // Inject the 4 historical land:isolation-gate incident cases: pr:41267, pr:41515, pr:41559, pr:41515.
  const injectedSpec: ReadonlyArray<{ readonly pr: number; readonly tag: string; readonly at: string }> = [
    { pr: 41267, tag: 'a', at: '2026-12-01T14:10:00Z' },
    { pr: 41515, tag: 'b', at: '2026-12-01T15:20:00Z' },
    { pr: 41559, tag: 'c', at: '2026-12-01T16:14:34Z' },
    { pr: 41515, tag: 'd', at: '2026-12-01T16:58:43Z' },
  ];
  const since = Date.parse('2026-12-01T00:00:00Z');
  const injectedRows: LedgerRow[] = injectedSpec.map((item) => ({
    at: item.at,
    pr: item.pr,
    head: makeHead(item.pr, seed, item.tag),
    mode: 'live',
    event: 'refused',
    cls: 'isolation-gate',
    why: 'gate refused this head: STOP isolation-gate rc=2 (전체 트리 검사 — pr land 와 같은 검사)',
  }));

  if (!injectedRows.every((row) => legacyIsolationUnmeasured(row.cls, row.why))) {
    return fail('legacy-rc2-not-detected', 'expected all 4 injected rc=2 rows to match legacyIsolationUnmeasured');
  }
  const repairedDeaths = extractLandRefusalDeaths(injectedRows, since, classifyLandExit);
  if (repairedDeaths.deaths.length !== 0) {
    return fail('repaired-repeat-not-zero', JSON.stringify(repairedDeaths.deaths));
  }
  for (const row of injectedRows) {
    if (stickyRefusal(injectedRows, row.pr, row.head, 'ctx').binding !== undefined) {
      return fail('sticky-not-cleared', `pr=${row.pr} still stuck on legacy rc=2`);
    }
  }

  // Run live tickLand against unblocked PR #41559 (lands) + injected recurring rc=1 failure path PR #41515.
  const orgRoot = mkdtempSync(join(tmpdir(), `sim-tig-org-s${seed}-`));
  const stateRoot = mkdtempSync(join(tmpdir(), `sim-tig-state-s${seed}-`));
  try {
    const orgPath = join(orgRoot, 'federation.yaml');
    writeFileSync(orgPath, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const pr41559 = makePr(41559, makeHead(41559, seed, 'c'));
    const pr41515 = makePr(41515, makeHead(41515, seed, 'd'));
    appendLedger(stateRoot, injectedRows[2]!);

    const offendingPath = `src/machines/sim-case-${seed}.ts: 0 → 1 (+1 신규 하드코딩 · 후보 1줄, baseline 초과 1줄)`;
    const rc1Raw = `✗ isolation-gate FAIL on merge result — STOP\n  ${offendingPath}\nSTOP isolation-gate rc=1 (전체 트리 검사 — pr land 와 같은 검사)`;
    if (classifyLandExit(9, rc1Raw) !== 'isolation-gate' || !isolationCause(rc1Raw).includes(`src/machines/sim-case-${seed}.ts`)) {
      return fail('rc1-cause-lost', rc1Raw);
    }

    let landed41559 = false;
    const cards: Array<{ to: string | string[]; body: string }> = [];
    const deps: LandDeps = {
      now: () => new Date('2026-12-02T04:00:00Z'),
      stateRoot,
      mode: 'live',
      slots: 2,
      org: { path: orgPath },
      listPrs: async () => [pr41559, pr41515],
      prNow: async (n) => ({ ...(n === 41559 ? pr41559 : pr41515), state: n === 41559 && landed41559 ? 'MERGED' : 'OPEN' }),
      receipt: (n, h) => makeReceipt(n, h),
      olderReceiptHead: () => null,
      focused: () => ({ pass: 8, fail: 0 }),
      security: () => [],
      staleRevert: () => ({ ok: true }),
      land: async (pr) => {
        if (pr.number === 41559) {
          landed41559 = true;
          return { rc: 0, text: '' };
        }
        return { rc: 9, text: rc1Raw };
      },
      post: (to, body) => cards.push({ to, body }),
      record: () => {},
    };

    const tick = await tickLand(deps);
    if (tick.landed.join(',') !== '41559') {
      return fail('unblocked-pr-did-not-land', JSON.stringify(tick.landed));
    }

    const ledgerRows = readLedger(stateRoot);
    const refused41515 = ledgerRows.find((r) => r.pr === 41515 && r.event === 'refused');
    if (!refused41515 || refused41515.cls !== 'isolation-gate' || !refused41515.why?.includes(`src/machines/sim-case-${seed}.ts`)) {
      return fail('failure-path-refusal-missing', JSON.stringify(refused41515));
    }
    if (!cards.some((c) => c.body.includes('#41515') && c.body.includes(`src/machines/sim-case-${seed}.ts`))) {
      return fail('failure-path-card-missing', JSON.stringify(cards));
    }

    // Failure path: genuine rc=1 recurrences across two cases must record recurring isolation-gate deaths.
    const recurrenceRows: LedgerRow[] = [
      refused41515,
      {
        at: '2026-12-02T04:05:00Z',
        pr: 41267,
        head: makeHead(41267, seed, 'e'),
        mode: 'live',
        event: 'refused',
        cls: 'isolation-gate',
        why: rc1Raw,
      },
    ];
    const recurrenceDeaths = extractLandRefusalDeaths(recurrenceRows, since, classifyLandExit);
    if (recurrenceDeaths.deaths.length !== 2 || recurrenceDeaths.deaths.some((d) => d.cls !== 'isolation-gate')) {
      return fail('recurrence-death-not-recorded', JSON.stringify(recurrenceDeaths.deaths));
    }

    ctx.recorder.event('sup:ta-land-isolation-gate', {
      seed,
      engine: ctx.engine,
      injectedCases: ['pr:41267', 'pr:41515', 'pr:41559', 'pr:41515'],
      shiftLeftGate: 'scripts/ci-isolation-hardcode-gate.test.ts',
      repairedRepeats: repairedDeaths.deaths.length,
      failurePathDeaths: recurrenceDeaths.deaths.length,
      verdict: 'pass',
    });
    return { ok: true };
  } finally {
    rmSync(orgRoot, { recursive: true, force: true });
    rmSync(stateRoot, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'TA-LAND-LAND-ISOLATION-GATE',
    title: 'TA-LAND-LAND-ISOLATION-GATE: shift-left ratchet, 4-case rc=2 unstick (0 repeats), and rc=1 recurrence failure path',
    run: sceneTaLandIsolationGate,
  },
];
