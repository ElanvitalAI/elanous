// E4 simulation for LAND-STEWARD-KPI-ACCURACY (0.4.5 P2 · Terra r3 FU on #40386).
// Pins all Terra r3 findings end-to-end:
//   1) Actual landing timestamp (`doneAt`) vs tick start (`at`): a tick starting at 10:00 that lands at 10:40
//      still counts at 11:01 in `landsLastHour` and `next-hour` forecast; crash-resumed lands stamp `mergedAt`
//      into `doneAt`; duplicate landed rows for the same PR are deduplicated; voice reports `doneAt`.
//   2) Verified CEO level path: `probeVerifiedCeoSurface` + `verifyLevelCaller('CEO', ...)` accepts verified
//      CEO owner-digest/surface calls and persists `level.json` (`by: 'CEO'`), while unverified shell `--by CEO`
//      calls fail closed without leaking bogus `bus --as/--type` flags.
//   3) PR number extraction regex (`extractPrNumber`): handles `#1`..`#9999999` (`#123`), `PR 123`, `pr:123`,
//      `/pull/123`, bare 4–7 digit numbers, prevents dates/years (`2026-12-01`) from stealing matches or turning
//      general blocked queries into fake `#2026` lookups, and rejects `#0` / 8-digit numbers.
//   4) Policy exception `security-finding` reaches L0 supervisor (`TC`) even when `terminalOwner` is active.
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLedger, tickLand, type LandDeps, type LedgerRow, type PrInfo } from '../land-graph/land-graph.js';
import { landedTimestamp, landMetrics } from '../land-graph/metrics.js';
import { answer, extractPrNumber } from '../land-graph/voice.js';
import { landGraphAgentTick, landVoiceView } from '../loop-agent/v3/land-graph-kind.js';
import { verifyLevelCaller } from './cli.js';
import { fileMemory, loadCards, STEWARD_ID, STEWARD_SEAT, STEWARD_SUPERVISOR } from './memory.js';

const tempDirs: string[] = [];
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

function makeOrgFile(): string {
  const dir = makeTempDir('lska-org-');
  const p = join(dir, 'federation.yaml');
  writeFileSync(p, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
  return p;
}

const hx = (n: number, ch = 'a') => `${String(n).padStart(6, '0')}${ch.repeat(34)}`;
const mkPr = (n: number, extra: Partial<PrInfo> = {}): PrInfo => ({
  number: n,
  head: hx(n),
  base: 'main',
  draft: false,
  state: 'OPEN',
  title: `pr ${n}`,
  author: 'UX',
  files: [`src/f${n}.ts`],
  headRef: `branch-${n}`,
  ...extra,
});

function makeDeps(stateRoot: string, orgPath: string, overrides: Partial<LandDeps> = {}): LandDeps {
  return {
    now: () => new Date('2026-12-01T10:00:00.000Z'),
    stateRoot,
    mode: 'live',
    slots: 2,
    org: { path: orgPath },
    listPrs: async () => [],
    prNow: async () => null,
    receipt: () => null,
    olderReceiptHead: () => null,
    focused: () => 'unreadable',
    security: () => [],
    land: async () => ({ rc: 0, text: '' }),
    post: () => {},
    record: () => {},
    ...overrides,
  };
}

describe('LAND-STEWARD-KPI-ACCURACY (Terra r3 FU)', () => {
  test('10:00 tick landing at 10:40 still counts at 11:01 in landsLastHour, forecast, and voice; dedupes & resumes doneAt', async () => {
    const stateRoot = makeTempDir('lska-kpi-');
    const orgPath = makeOrgFile();
    let clockMs = Date.parse('2026-12-01T10:00:00.000Z');
    const pr = mkPr(5001);
    let merged = false;

    const deps = makeDeps(stateRoot, orgPath, {
      now: () => new Date(clockMs),
      listPrs: async () => (merged ? [] : [pr]),
      prNow: async () => ({ ...pr, state: merged ? 'MERGED' : 'OPEN', mergedAt: merged ? '2026-12-01T10:40:00.000Z' : undefined }),
      receipt: (n, h) => ({
        dir: `/r/${n}-${h.slice(0, 12)}-worker1`,
        head: h,
        host: 'worker1',
        focused: ['a.test.ts'],
        rawDir: '',
        focusedExit: 0,
      }),
      focused: () => ({ pass: 5, fail: 0 }),
      land: async () => {
        // Simulates a 40-minute land: tick started at 10:00, actual merge finishes at 10:40.
        clockMs = Date.parse('2026-12-01T10:40:00.000Z');
        merged = true;
        return { rc: 0, text: '' };
      },
    });

    const tick = await landGraphAgentTick(
      deps,
      { memory: fileMemory(stateRoot), channel: () => {} },
      loadCards(),
      { id: STEWARD_ID, address: STEWARD_SEAT, l0Fallback: STEWARD_SUPERVISOR },
    );
    expect(tick.landed).toEqual([5001]);

    // At 11:01 (61m after tick start 10:00, but only 21m after actual landing 10:40): MUST still count!
    clockMs = Date.parse('2026-12-01T11:01:00.000Z');
    const rows = readLedger(stateRoot);
    const landedRow = rows.find(r => r.event === 'landed' && r.pr === 5001)!;
    expect(landedRow.at).toBe('2026-12-01T10:00:00.000Z');
    expect(landedRow.doneAt).toBe('2026-12-01T10:40:00.000Z');
    expect(landedTimestamp(landedRow)).toBe('2026-12-01T10:40:00.000Z');

    const kpiAt1101 = landMetrics({
      rows,
      tick: { decisions: [], ready: 0 },
      book: { jobs: {} },
      prs: [],
      now: new Date(clockMs),
    });
    expect(kpiAt1101.landsLastHour).toBe(1);
    expect(kpiAt1101.landsToday).toBe(1);

    // Voice answer for #5001 reports actual doneAt time (10:40), not tick start (10:00).
    const voice = await landVoiceView(deps, STEWARD_SEAT);
    const whyAns = answer('왜 #5001 안 들어가?', voice, { id: STEWARD_ID, l0: STEWARD_SUPERVISOR });
    expect(whyAns.text).toContain('12-01T10:40');
    expect(whyAns.text).not.toContain('12-01T10:00');

    // Duplicate landed rows for the same PR count once, and malformed doneAt falls back safely to `at`.
    const dupRows: LedgerRow[] = [
      ...rows,
      { at: '2026-12-01T10:45:00.000Z', doneAt: '2026-12-01T10:45:00.000Z', pr: 5001, head: pr.head, mode: 'live', event: 'landed' },
      { at: '2026-12-01T10:50:00.000Z', doneAt: 'not-a-date', pr: 5002, head: hx(5002), mode: 'live', event: 'landed' },
    ];
    const dedupKpi = landMetrics({
      rows: dupRows,
      tick: { decisions: [], ready: 0 },
      book: { jobs: {} },
      prs: [],
      now: new Date(clockMs),
    });
    expect(dedupKpi.landsLastHour).toBe(2);

    // Crash-resume path stamps p.mergedAt into doneAt.
    const resumeState = makeTempDir('lska-resume-');
    const resumePr = mkPr(5003);
    const resumeDeps = makeDeps(resumeState, orgPath, {
      now: () => new Date('2026-12-01T10:55:00.000Z'),
      listPrs: async () => [],
      prNow: async () => ({ ...resumePr, state: 'MERGED', mergedAt: '2026-12-01T10:42:00.000Z' }),
    });
    // Seed an unfinished `landing` row from a crashed 09:50 tick.
    const ledgerDir = join(resumeState, 'land-graph');
    mkdirSync(ledgerDir, { recursive: true });
    writeFileSync(
      join(ledgerDir, 'ledger.jsonl'),
      `${JSON.stringify({ at: '2026-12-01T09:50:00.000Z', pr: 5003, head: resumePr.head, mode: 'live', event: 'landing' })}\n`,
    );
    const resumed = await tickLand(resumeDeps);
    expect(resumed.landed).toEqual([5003]);
    const resumedRow = readLedger(resumeState).find(r => r.event === 'landed' && r.pr === 5003);
    expect(resumedRow?.doneAt).toBe('2026-12-01T10:42:00.000Z');
  });

  test('supports verified CEO level caller path while refusing unverified shell --by CEO fail-closed', () => {
    const ownerEmail = 'ceo-owner@elanous.invalid';
    const ownerHash = createHash('sha256').update(ownerEmail).digest('hex');
    const noProxy = { ok: false as const, line: 'no proxy grant' };

    // 1. Unverified shell `--by CEO` fails closed with clean `land steward level` message (no bus-cli flag leak).
    const refusedShell = verifyLevelCaller('CEO', { callerSeat: 'UX', proxy: noProxy, ceoEnv: {} });
    expect(refusedShell.ok).toBe(false);
    if (!refusedShell.ok) {
      expect(refusedShell.line).toContain('land steward level: --by CEO');
      expect(refusedShell.line).not.toContain('--type ceo-request');
      expect(refusedShell.line).not.toContain('--as CLAUDE-OP');
    }

    // 2. Wrong email digest fails closed.
    const wrongRes = verifyLevelCaller('CEO', {
      callerSeat: null,
      proxy: noProxy,
      ceoEnv: {
        ELANOUS_RESERVED_JOOSUNG_GOOGLE_EMAIL_SHA256: ownerHash,
        ELANOUS_CEO_ACTOR_EMAIL: 'impostor@elanous.invalid',
        ELANOUS_CEO_SURFACE: 'telegram',
      },
    });
    expect(wrongRes.ok).toBe(false);

    // 3. Verified CEO owner-digest surface succeeds and persists level.json with by='CEO'.
    const okCaller = verifyLevelCaller('CEO', {
      callerSeat: null,
      proxy: noProxy,
      ceoEnv: {
        ELANOUS_RESERVED_JOOSUNG_GOOGLE_EMAIL_SHA256: ownerHash,
        ELANOUS_CEO_ACTOR_EMAIL: ownerEmail,
        ELANOUS_CEO_SURFACE: 'telegram',
      },
    });
    expect(okCaller).toEqual({ ok: true, seat: 'CEO' });

    const stateRoot = makeTempDir('lska-ceo-level-');
    const mem = fileMemory(stateRoot);
    mem.setLevel('shadow', 'CEO', 'CEO verified pause');
    expect(mem.level().level).toBe('shadow');
    expect(mem.level().by).toBe('CEO');
    expect(() => mem.setLevel('off', 'UX', 'unauthorized')).toThrow('may change the land-steward level');
  });

  test('extractPrNumber handles wide PR lengths and prevents dates/years from stealing PR or blocked queries', async () => {
    expect(extractPrNumber('왜 #1 안 들어가?')).toBe(1);
    expect(extractPrNumber('왜 #12 안 들어가?')).toBe(12);
    expect(extractPrNumber('왜 #123 안 들어가?')).toBe(123);
    expect(extractPrNumber('1234567 왜 막혀?')).toBe(1234567);
    expect(extractPrNumber('PR 123 왜 안 들어가?')).toBe(123);
    expect(extractPrNumber('pr:41234 상태')).toBe(41234);
    expect(extractPrNumber('https://github.com/acme/repo/pull/41234 왜 막혀?')).toBe(41234);
    // Explicit #N always wins over earlier date/year tokens.
    expect(extractPrNumber('2026-12-01 #123 왜 안 들어가?')).toBe(123);
    expect(extractPrNumber('2026년 12월 #12 왜 막혀?')).toBe(12);
    // Dates alone never look like PR #2026.
    expect(extractPrNumber('2026-12-01 지금 왜 막혀?')).toBeNull();
    expect(extractPrNumber('0.4.5 2026년 왜 막혀?')).toBeNull();
    // Invalid / overflow numbers rejected.
    expect(extractPrNumber('왜 #0 안 들어가?')).toBeNull();
    expect(extractPrNumber('왜 #12345678 안 들어가?')).toBeNull();

    // End-to-end voice check: date-prefixed general blocked question routes to 'blocked', NOT fake pr:#2026.
    const stateRoot = makeTempDir('lska-voice-');
    const orgPath = makeOrgFile();
    const blockedPr = mkPr(123);
    const v = await landVoiceView(makeDeps(stateRoot, orgPath, { listPrs: async () => [blockedPr] }), STEWARD_SEAT);
    const generalBlocked = answer('2026-12-01 지금 왜 막혀?', v, { id: STEWARD_ID, l0: STEWARD_SUPERVISOR });
    expect(generalBlocked.kind).toBe('blocked');
    expect(generalBlocked.evidence).toEqual(['pr:#123']);

    const specificPr = answer('2026-12-01 #123 왜 안 들어가?', v, { id: STEWARD_ID, l0: STEWARD_SUPERVISOR });
    expect(specificPr.kind).toBe('why');
    expect(specificPr.evidence[0]).toBe('pr:#123');
  });

  test('security-finding policy exception reaches L0 supervisor (TC) even when terminalOwner is active', async () => {
    const stateRoot = makeTempDir('lska-sec-');
    const orgPath = makeOrgFile();
    const posts: Array<{ to: string; body: string }> = [];
    const secPr = mkPr(6001, { author: 'HAND-UX', files: ['src/auth/token.ts'] });

    const deps = makeDeps(stateRoot, orgPath, {
      listPrs: async () => [secPr],
      receipt: (n, h) => ({
        dir: `/r/${n}-${h.slice(0, 12)}-worker1`,
        head: h,
        host: 'worker1',
        focused: ['a.test.ts'],
        rawDir: '',
        focusedExit: 0,
      }),
      focused: () => ({ pass: 2, fail: 0 }),
      security: () => ['src/auth/token.ts'],
      terra: () => ({ verdict: 'FAIL', securityFindings: ['token-bypass'] }),
      post: (to, body) => { posts.push({ to, body }); },
    });

    const tick = await landGraphAgentTick(
      deps,
      { memory: fileMemory(stateRoot), channel: () => {} },
      loadCards(),
      { id: STEWARD_ID, address: STEWARD_SEAT, l0Fallback: STEWARD_SUPERVISOR },
    );
    expect(tick.landed).toEqual([]);
    expect(tick.decisions[0]?.cls).toBe('security-finding');
    // Policy exception routes directly to TC (landing L0 supervisor) even with terminalOwner active.
    expect(posts.some(p => p.to === 'TC' && p.body.includes('security-finding') && p.body.includes('#6001'))).toBe(true);
  });
});
