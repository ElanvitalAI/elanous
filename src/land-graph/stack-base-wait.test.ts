// LAND-STACK-BASE-WAIT (0.4.3 P0):
//  1) Stacked PRs over open base PRs classify as `wait waits-on-base #N` (0 base-not-main refusals, 0 incidents, auto-resolves legacy base-not-main cases)
//  2) Stale sticky `base-not-main` refusal clears immediately once `pr.base === 'main'` (and `land graph status` shows 0 base-not-main refuse)
//  3) When base PR lands (same tick or prior tick), stacked children auto-retarget to `main` + queue smart-merge rebuild
//  4) Closed (unmerged) base PRs emit close-candidate cards (deduped, no refusal incident) and classify as triage `candidate`
import { afterEach, describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerLandCommands } from '../cli/land-graph-cli.js';
import { openCase, readCases } from '../kit/case-ledger/index.js';
import { livePrTriagePolicy, triageRows, type TriagePr } from '../kit/pr-aging/index.js';
import {
  appendLedger,
  decide,
  readLedger,
  stickyRefusal,
  tickLand,
  type BasePrInfo,
  type LandDeps,
  type PrInfo,
  type Receipt,
} from './land-graph.js';
import { extractLandRefusalDeaths } from './refusal-deaths.js';
import { nextAction } from './red-receipt.js';
import { INCIDENT_DOMAIN, parseIncidentPolicy } from './refusal-incident.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmpDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

const hx = (n: number, c = 'a') => `${c}${String(n).padStart(7, '0')}`.padEnd(40, '0');
const mkPr = (n: number, o: Partial<PrInfo> = {}): PrInfo => ({
  number: n,
  head: hx(n),
  base: 'main',
  headRef: `feat/pr-${n}`,
  draft: false,
  state: 'OPEN',
  title: `pr ${n}`,
  author: 'HAND-1',
  files: [`src/f${n}.ts`],
  ...o,
});
const mkReceipt = (pr: number, head: string): Receipt => ({
  dir: `/tmp/r/${pr}-${head.slice(0, 12)}-h1`,
  head,
  host: 'h1',
  focused: [`src/f${pr}.test.ts`],
  focusedExit: 0,
  rawDir: '',
  focusedBaseline: { mine: 0, onMain: 0, newFailures: [] },
});

const INCIDENT_YAML = `
incident:
  supervisor: train-manager
  clock_min: 120
  per_tick_max: 8
  kpi_window_h: 24
  eln_op: OP
  coordinator_default: TC
  owner_fallback: DSP
  skip: [main-moved-overlap, head-moved, gh-error, tsc-timeout, waits-on-base, base-not-main]
  branch_owners:
    - { match: '^feat/', seat: HAND-1 }
`;

describe('LAND-STACK-BASE-WAIT — stacked base classification & lifecycle', () => {
  test('decide() never returns refuse base-not-main: open base → wait waits-on-base #N; closed base → close-candidate card', () => {
    const child = mkPr(39865, { base: 'feat/pr-39824' });
    const baseFacts = {
      pr: child,
      receipt: mkReceipt(child.number, child.head),
      olderReceiptHead: null,
      focused: { pass: 5, fail: 0 },
      hold: null,
      security: [],
      landedBefore: false,
    };

    const openDec = decide({ ...baseFacts, basePr: { state: 'OPEN', number: 39824 } });
    expect(openDec.action).toBe('wait');
    expect(openDec.cls).toBe('waits-on-base');
    expect(openDec.why).toContain('waits-on-base #39824');
    expect(openDec.card).toBeUndefined();

    const closedDec = decide({ ...baseFacts, basePr: { state: 'CLOSED', number: 39613 } });
    expect(closedDec.action).toBe('wait');
    expect(closedDec.cls).toBe('waits-on-base');
    expect(closedDec.why).toContain('waits-on-base #39613 closed');
    expect(closedDec.card?.body).toContain('close-candidate');
    expect(closedDec.card?.body).toContain('#39613');

    expect(nextAction('waits-on-base', child, { landingOwner: 'TC' })).toEqual({
      owner: 'land-graph',
      action: 'wait for base PR to land (auto-retarget to main)',
    });
  });

  test('stale sticky base-not-main refusal does not bind once pr.base is main, and extractLandRefusalDeaths excludes base-not-main / waits-on-base', () => {
    const root = tmpDir('stack-stale-');
    const pr40725 = mkPr(40725, { base: 'main' });
    const t0 = new Date(1_800_000_000_000).toISOString();
    appendLedger(root, {
      at: t0,
      pr: pr40725.number,
      head: pr40725.head,
      mode: 'live',
      event: 'refused',
      cls: 'base-not-main',
      why: 'REFUSE base=',
    });
    const rows = readLedger(root);
    expect(stickyRefusal(rows, pr40725.number, pr40725.head, 'ctx-1').binding).toBeUndefined();
    const deaths = extractLandRefusalDeaths(rows, 1_799_000_000_000, () => null);
    expect(deaths.deaths).toHaveLength(0);
  });

  test('open base waits without incident (auto-resolving legacy base-not-main case), base land triggers same-tick retarget + rebuild, closed base sends one close-candidate card', async () => {
    const root = tmpDir('stack-tick-');
    const baseMs = 1_800_000_000_000;
    let nowMs = baseMs;
    const incidentPol = parseIncidentPolicy(INCIDENT_YAML)!;

    // Seed a legacy pre-deploy incident case `pr-39865-base-not-main` to verify auto-resolution.
    openCase(
      root,
      {
        domain: INCIDENT_DOMAIN,
        id: 'pr-39865-base-not-main',
        subject: `#39865@${hx(39865).slice(0, 12)} base-not-main`,
        owner: 'HAND-1',
        slaMin: 120,
        by: 'land-graph',
        why: 'legacy base-not-main',
        meta: { kind: 'incident', coordinator: 'TC', clockMin: 120 },
      },
      new Date(nowMs - 600_000),
    );

    const parent = mkPr(39824, { headRef: 'feat/parent-39824', base: 'main' });
    const childA = mkPr(39865, { base: 'feat/parent-39824', headRef: 'feat/child-39865' });
    const orphanChild = mkPr(39621, { base: 'feat/closed-39613', headRef: 'feat/child-39621' });
    const fixedBasePr = mkPr(40725, { base: 'main', headRef: 'feat/fixed-40725' });

    // Seed stale base-not-main refusal on #40725 (whose base is now main).
    appendLedger(root, {
      at: new Date(nowMs - 300_000).toISOString(),
      pr: fixedBasePr.number,
      head: fixedBasePr.head,
      mode: 'live',
      event: 'refused',
      cls: 'base-not-main',
      why: 'REFUSE base=',
    });

    const prs: PrInfo[] = [parent, childA, orphanChild, fixedBasePr];
    const retargeted: number[] = [];
    const rebuilt: Array<{ pr: number; parents?: readonly string[] }> = [];
    const posts: Array<{ to: string; body: string }> = [];
    const landedSet = new Set<number>();

    const deps: LandDeps = {
      now: () => new Date(nowMs),
      stateRoot: root,
      mode: 'live',
      slots: 2,
      incident: incidentPol,
      listPrs: async () => prs.filter((p) => !landedSet.has(p.number)).map((p) => ({ ...p })),
      prNow: async (n) => {
        const hit = prs.find((p) => p.number === n);
        if (!hit) return null;
        return { ...hit, state: landedSet.has(n) ? 'MERGED' : 'OPEN' };
      },
      receipt: (n, h) => (n === 39824 || n === 40725 ? mkReceipt(n, h) : mkReceipt(n, h)),
      olderReceiptHead: () => null,
      focused: () => ({ pass: 10, fail: 0 }),
      security: () => [],
      land: async (p) => {
        landedSet.add(p.number);
        return { rc: 0, text: 'MERGED' };
      },
      post: (to, body) => { posts.push({ to, body }); },
      record: () => {},
      basePrState: (p): BasePrInfo | null => {
        if (p.base === 'feat/closed-39613') return { state: 'CLOSED', number: 39613 };
        if (p.base === 'feat/parent-39824' && landedSet.has(39824)) return { state: 'MERGED', number: 39824, head: parent.head };
        return { state: 'UNKNOWN' };
      },
      retargetToMain: (p) => {
        retargeted.push(p.number);
        const target = prs.find((x) => x.number === p.number)!;
        target.base = 'main';
        return { ok: true };
      },
      smartMerge: {
        mergedHeads: () => (landedSet.has(39824) ? [parent.head] : []),
        mergedBaseHead: (p) => (p.base === 'feat/parent-39824' && landedSet.has(39824) ? parent.head : null),
      },
      finisher: {
        launchPregate: () => ({ ok: true, pid: 1001 }),
        alive: () => false,
        refresh: (p, ctx) => {
          rebuilt.push({ pr: p.number, ...(ctx?.parentHeads ? { parents: ctx.parentHeads } : {}) });
          const target = prs.find((x) => x.number === p.number)!;
          target.head = hx(p.number, 'b');
          return { result: 'rebuilt', newHead: target.head };
        },
      },
    };

    // Tick 1: parent #39824 and stale-refused #40725 both land; childA #39865 starts as waits-on-base #39824
    // and gets IMMEDIATELY retargeted to main + rebuilt onto main in the same tick once #39824 lands!
    // orphanChild #39621 gets waits-on-base #39613 closed + 1 close-candidate card (no incident).
    const tick1 = await tickLand(deps);
    expect(tick1.decisions.filter((d) => d.action === 'refuse' && d.cls === 'base-not-main')).toHaveLength(0);
    expect(tick1.decisions.find((d) => d.pr === 39865)).toMatchObject({ action: 'wait', cls: 'waits-on-base' });
    expect(tick1.decisions.find((d) => d.pr === 39865)?.why).toContain('#39824');
    expect(tick1.decisions.find((d) => d.pr === 39621)).toMatchObject({ action: 'wait', cls: 'waits-on-base' });
    expect(tick1.closeCandidates).toHaveLength(1);
    expect(tick1.closeCandidates![0]!.basePr).toBe(39613);
    expect(tick1.landed.sort((a, b) => a - b)).toEqual([39824, 40725]);
    expect(retargeted).toEqual([39865]);
    expect(childA.base).toBe('main');
    expect(rebuilt.some((r) => r.pr === 39865 && r.parents?.includes(parent.head))).toBe(true);
    expect(posts.some((m) => m.body.includes('close-candidate') && m.body.includes('#39621') && m.body.includes('#39613'))).toBe(true);

    // Legacy base-not-main incident for #39865 auto-resolved, and 0 new base-not-main/waits-on-base incidents opened!
    const cases = readCases(root, INCIDENT_DOMAIN);
    const legacyCase = cases.find((c) => c.id === 'pr-39865-base-not-main');
    expect(legacyCase?.state).toBe('resolved');
    expect(cases.filter((c) => c.state !== 'resolved')).toHaveLength(0);

    // Tick 2 (5 min later): #39621 close-candidate card is NOT duplicated; #39865 (now base=main, rebuilt head) lands!
    nowMs += 5 * 60_000;
    const prevPostCount = posts.length;
    const tick2 = await tickLand(deps);
    expect(tick2.decisions.filter((d) => d.action === 'refuse' && d.cls === 'base-not-main')).toHaveLength(0);
    expect(tick2.landed).toContain(39865);
    expect(posts.slice(prevPostCount).filter((m) => m.body.includes('close-candidate'))).toHaveLength(0);
  });

  test('eln land graph status shows 0 base-not-main refuse even with legacy ledger rows, projecting stacked PRs to waits-on-base', async () => {
    const root = tmpDir('stack-status-');
    const nowIso = new Date(1_800_000_000_000).toISOString();
    const pParent = mkPr(39824, { headRef: 'feat/parent-39824', base: 'main' });
    const pStacked = mkPr(39865, { base: 'feat/parent-39824', headRef: 'feat/child-39865' });
    const pFixed = mkPr(40725, { base: 'main', headRef: 'feat/fixed-40725' });

    // Legacy ledger rows still have `refused base-not-main` for both #39865 (stacked) and #40725 (now main).
    appendLedger(root, { at: nowIso, pr: 39865, head: pStacked.head, mode: 'live', event: 'decision', action: 'refuse', cls: 'base-not-main', why: 'base feat/parent-39824' });
    appendLedger(root, { at: nowIso, pr: 40725, head: pFixed.head, mode: 'live', event: 'refused', cls: 'base-not-main', why: 'REFUSE base=' });

    const prevExit = process.exitCode;
    const logs: string[] = [];
    const origLog = console.log;
    console.log = (...args: unknown[]) => logs.push(args.map(String).join(' '));
    try {
      const prog = new Command();
      registerLandCommands(prog, () => ({
        now: () => new Date(1_800_000_000_000),
        stateRoot: root,
        mode: 'live',
        slots: 2,
        listPrs: async () => [pParent, pStacked, pFixed],
        prNow: async () => null,
        receipt: () => null,
        olderReceiptHead: () => null,
        focused: () => 'unreadable',
        security: () => [],
        land: async () => ({ rc: 0, text: '' }),
        post: () => {},
        record: () => {},
      }));
      await prog.parseAsync(['land', 'graph', 'status', '--json'], { from: 'user' });
    } finally {
      console.log = origLog;
      process.exitCode = prevExit ?? 0;
    }
    const status = JSON.parse(logs.join('\n')) as { latest: Array<{ pr: number; action?: string; cls?: string; why?: string }> };
    expect(status.latest.filter((r) => r.cls === 'base-not-main')).toHaveLength(0);
    expect(status.latest.find((r) => r.pr === 40725)).toBeUndefined();
    expect(status.latest.find((r) => r.pr === 39865)).toMatchObject({ action: 'wait', cls: 'waits-on-base' });
    expect(status.latest.find((r) => r.pr === 39865)?.why).toContain('#39824');
  });

  test('pr-triage classifies stacked drafts with baseState=open as wait and baseState=closed as close candidate (no base-not-main incident)', () => {
    const pol = livePrTriagePolicy()!;
    const nowMs = 1_800_000_000_000;
    const basePrRow: Omit<TriagePr, 'pr' | 'head' | 'base' | 'baseState' | 'basePr'> = {
      draft: true,
      title: 'stacked draft',
      labels: [],
      headAt: { at: nowMs - 3_600_000, source: 'commit' },
      held: false,
      green: 'LIGHT_PASS_NOT_FULL_GATE',
      olderReceipt: false,
      redSteps: [],
      landRefusals: [],
      cell: null,
    };
    const rows = triageRows([
      { ...basePrRow, pr: 39865, head: hx(39865), base: 'feat/39824', baseState: 'open', basePr: 39824 },
      { ...basePrRow, pr: 39621, head: hx(39621), base: 'feat/39613', baseState: 'closed', basePr: 39613 },
    ], pol, nowMs);
    expect(rows.find((r) => r.pr === 39865)).toMatchObject({ cls: 'wait' });
    expect(rows.find((r) => r.pr === 39865)?.why).toContain('waits-on-base #39824');
    expect(rows.find((r) => r.pr === 39621)).toMatchObject({ cls: 'candidate' });
    expect(rows.find((r) => r.pr === 39621)?.why).toContain('#39613');
    expect(rows.filter((r) => r.incident === 'base-not-main')).toHaveLength(0);
  });
});
