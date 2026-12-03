// SIM-WORLD supervisors · LAND-STACK-BASE-WAIT (0.4.3 P0):
// End-to-end synthetic land-graph + status + triage verification:
//  - 2 stacked PRs over an open base PR → `wait waits-on-base #parent` (0 base-not-main refuse, 0 incidents, legacy incident auto-resolved)
//  - 1 PR with stale sticky `base-not-main` refusal whose base is already `main` → clears and lands cleanly
//  - 1 stacked PR over a closed (unmerged) base PR → `wait waits-on-base #closed`, emits 1 close-candidate card (deduped), 0 refusal incidents
//  - Base PR lands → stacked children auto-retarget to `base=main` within <= 10 min + smart-merge rebuild onto main + land on next tick
//  - `eln land graph status --json` shows `base-not-main` refuse = 0 across all seeds 1..5 and both engines (legacy + graph).
import { Command } from 'commander';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerLandCommands } from '../../../cli/land-graph-cli.js';
import { openCase, readCases } from '../../../kit/case-ledger/index.js';
import { livePrTriagePolicy, triageRows } from '../../../kit/pr-aging/index.js';
import {
  appendLedger,
  tickLand,
  type BasePrInfo,
  type LandDeps,
  type PrInfo,
  type Receipt,
} from '../../../land-graph/land-graph.js';
import { INCIDENT_DOMAIN, parseIncidentPolicy } from '../../../land-graph/refusal-incident.js';
import type { SimWorldEngine, SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

const hx = (seed: number, n: number, tag = 'a') => `${tag}${seed}${String(n).padStart(6, '0')}`.padEnd(40, '0');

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

async function readLandStatusJson(depsFactory: () => LandDeps): Promise<{ latest: Array<{ pr: number; action?: string; cls?: string; why?: string }> }> {
  const prevExit = process.exitCode;
  const logs: string[] = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => logs.push(args.map(String).join(' '));
  try {
    const prog = new Command();
    registerLandCommands(prog, depsFactory);
    await prog.parseAsync(['land', 'graph', 'status', '--json'], { from: 'user' });
  } finally {
    console.log = origLog;
    process.exitCode = prevExit ?? 0;
  }
  return JSON.parse(logs.join('\n')) as { latest: Array<{ pr: number; action?: string; cls?: string; why?: string }> };
}

async function runLandStackBaseWaitSeed(seed: number, engine: SimWorldEngine): Promise<{ outcome: SimWorldScenarioOutcome; summary?: Record<string, number | string> }> {
  const root = mkdtempSync(join(tmpdir(), `sim-land-stack-wait-${engine}-s${seed}-`));
  try {
    let nowMs = 1_800_000_000_000 + seed * 60_000;
    const pol = parseIncidentPolicy(INCIDENT_YAML)!;
    const baseNo = 40100 + seed * 10;
    const child1No = baseNo + 1;
    const child2No = baseNo + 2;
    const closedBaseNo = baseNo + 3;
    const orphanChildNo = baseNo + 4;
    const fixedMainNo = baseNo + 5;

    const parentBranch = `feat/stack-parent-${baseNo}`;
    const closedBranch = `feat/closed-parent-${closedBaseNo}`;

    const prs: PrInfo[] = [
      { number: baseNo, head: hx(seed, baseNo), base: 'main', headRef: parentBranch, draft: false, state: 'OPEN', title: `parent ${baseNo}`, author: 'HAND-1', files: [`src/p${baseNo}.ts`] },
      { number: child1No, head: hx(seed, child1No), base: parentBranch, headRef: `feat/child-${child1No}`, draft: false, state: 'OPEN', title: `child1 ${child1No}`, author: 'HAND-2', files: [`src/c${child1No}.ts`] },
      { number: child2No, head: hx(seed, child2No), base: parentBranch, headRef: `feat/child-${child2No}`, draft: false, state: 'OPEN', title: `child2 ${child2No}`, author: 'HAND-2', files: [`src/c${child2No}.ts`] },
      { number: orphanChildNo, head: hx(seed, orphanChildNo), base: closedBranch, headRef: `feat/orphan-${orphanChildNo}`, draft: false, state: 'OPEN', title: `orphan ${orphanChildNo}`, author: 'HAND-3', files: [`src/o${orphanChildNo}.ts`] },
      { number: fixedMainNo, head: hx(seed, fixedMainNo), base: 'main', headRef: `feat/fixed-${fixedMainNo}`, draft: false, state: 'OPEN', title: `fixed ${fixedMainNo}`, author: 'HAND-4', files: [`src/m${fixedMainNo}.ts`] },
    ];

    // Seed pre-deploy stale ledger refusals and legacy incident case.
    appendLedger(root, { at: new Date(nowMs - 600_000).toISOString(), pr: fixedMainNo, head: hx(seed, fixedMainNo), mode: 'live', event: 'refused', cls: 'base-not-main', why: 'REFUSE base=' });
    appendLedger(root, { at: new Date(nowMs - 600_000).toISOString(), pr: child1No, head: hx(seed, child1No), mode: 'live', event: 'decision', action: 'refuse', cls: 'base-not-main', why: `base ${parentBranch}` });
    openCase(root, {
      domain: INCIDENT_DOMAIN,
      id: `pr-${child1No}-base-not-main`,
      subject: `#${child1No}@${hx(seed, child1No).slice(0, 12)} base-not-main`,
      owner: 'HAND-2',
      slaMin: 120,
      by: 'land-graph',
      why: 'legacy base-not-main',
      meta: { kind: 'incident', coordinator: 'TC', clockMin: 120 },
    }, new Date(nowMs - 600_000));

    const landed = new Set<number>();
    let parentLandedAtMs: number | null = null;
    const retargetedAtMs = new Map<number, number>();
    const rebuiltPrs: number[] = [];
    const cards: Array<{ to: string; body: string }> = [];
    let allowParentLand = false;

    const mkReceipt = (n: number, h: string): Receipt => ({
      dir: `/tmp/sim-r/${n}-${h.slice(0, 12)}-h1`,
      head: h,
      host: 'h1',
      focused: [`src/t${n}.test.ts`],
      focusedExit: 0,
      rawDir: '',
      focusedBaseline: { mine: 0, onMain: 0, newFailures: [] },
    });

    const makeDeps = (): LandDeps => ({
      now: () => new Date(nowMs),
      stateRoot: root,
      mode: 'live',
      slots: 3,
      incident: pol,
      listPrs: async () => prs.filter((p) => !landed.has(p.number)).map((p) => ({ ...p })),
      prNow: async (n) => {
        const p = prs.find((x) => x.number === n);
        return p ? { ...p, state: landed.has(n) ? 'MERGED' : 'OPEN' } : null;
      },
      receipt: (n, h) => {
        if (n === baseNo && !allowParentLand) return null;
        return mkReceipt(n, h);
      },
      olderReceiptHead: () => null,
      focused: () => ({ pass: 8, fail: 0 }),
      security: () => [],
      land: async (p) => {
        landed.add(p.number);
        if (p.number === baseNo) parentLandedAtMs = nowMs;
        return { rc: 0, text: 'MERGED' };
      },
      post: (to, body) => { cards.push({ to, body }); },
      record: () => {},
      basePrState: (p): BasePrInfo | null => {
        if (p.base === closedBranch) return { state: 'CLOSED', number: closedBaseNo };
        if (p.base === parentBranch && landed.has(baseNo)) return { state: 'MERGED', number: baseNo, head: hx(seed, baseNo) };
        return { state: 'UNKNOWN' };
      },
      retargetToMain: (p) => {
        const target = prs.find((x) => x.number === p.number)!;
        target.base = 'main';
        retargetedAtMs.set(p.number, nowMs);
        return { ok: true };
      },
      smartMerge: {
        mergedHeads: () => (landed.has(baseNo) ? [hx(seed, baseNo)] : []),
        mergedBaseHead: (p) => (p.base === parentBranch && landed.has(baseNo) ? hx(seed, baseNo) : null),
      },
      finisher: {
        launchPregate: () => ({ ok: true, pid: 2000 + seed }),
        alive: () => false,
        refresh: (p) => {
          rebuiltPrs.push(p.number);
          const target = prs.find((x) => x.number === p.number)!;
          target.head = hx(seed, p.number, 'b');
          return { result: 'rebuilt', newHead: target.head };
        },
      },
    });

    // Check status BEFORE tick 1: even with legacy base-not-main rows in ledger, status reports 0 base-not-main refuse!
    const preStatus = await readLandStatusJson(makeDeps);
    if (preStatus.latest.some((r) => r.cls === 'base-not-main')) {
      return { outcome: fail('pre-status-base-not-main-leaked', preStatus.latest) };
    }
    const preChild1 = preStatus.latest.find((r) => r.pr === child1No);
    if (preChild1?.action !== 'wait' || preChild1?.cls !== 'waits-on-base') {
      return { outcome: fail('pre-status-child1-not-waits-on-base', preChild1) };
    }

    // Tick 1: parent not ready yet (no receipt) → child1 & child2 wait on parent, orphan gets close-candidate card, fixedMain lands!
    const tick1 = await tickLand(makeDeps());
    if (tick1.decisions.some((d) => d.action === 'refuse' && d.cls === 'base-not-main')) {
      return { outcome: fail('tick1-base-not-main-refuse', tick1.decisions) };
    }
    for (const cNo of [child1No, child2No]) {
      const dec = tick1.decisions.find((d) => d.pr === cNo);
      if (dec?.action !== 'wait' || dec?.cls !== 'waits-on-base' || !dec.why.includes(`#${baseNo}`)) {
        return { outcome: fail('tick1-stacked-not-waits-on-base', { cNo, dec }) };
      }
    }
    if (!tick1.landed.includes(fixedMainNo)) {
      return { outcome: fail('tick1-stale-fixed-main-did-not-land', tick1) };
    }
    if ((tick1.closeCandidates ?? []).length !== 1 || tick1.closeCandidates![0]!.basePr !== closedBaseNo) {
      return { outcome: fail('tick1-close-candidate-missing', tick1.closeCandidates) };
    }
    const postTick1Cases = readCases(root, INCIDENT_DOMAIN);
    if (postTick1Cases.some((c) => c.state !== 'resolved')) {
      return { outcome: fail('tick1-open-incidents-remained', postTick1Cases) };
    }

    // Tick 2 (+3 min): parent gets receipt and lands → child1 & child2 auto-retarget to main (<= 10 min) + rebuild!
    nowMs += 3 * 60_000;
    allowParentLand = true;
    const tick2 = await tickLand(makeDeps());
    if (!tick2.landed.includes(baseNo) || parentLandedAtMs === null) {
      return { outcome: fail('tick2-parent-did-not-land', tick2) };
    }
    const retargetWindowMs = 600_000;
    for (const cNo of [child1No, child2No]) {
      const target = prs.find((x) => x.number === cNo)!;
      const retAt = retargetedAtMs.get(cNo);
      if (target.base !== 'main' || retAt === undefined || retAt - parentLandedAtMs > retargetWindowMs) {
        return { outcome: fail('tick2-retarget-sla-missed', { cNo, base: target.base, retAt, parentLandedAtMs }) };
      }
      if (!rebuiltPrs.includes(cNo)) {
        return { outcome: fail('tick2-rebuild-not-triggered', { cNo, rebuiltPrs }) };
      }
    }

    // Tick 3 (+3 min): rebuilt children land on main; status has 0 base-not-main refuse; triage marks closed-base draft as candidate!
    nowMs += 3 * 60_000;
    const tick3 = await tickLand(makeDeps());
    if (!tick3.landed.includes(child1No) || !tick3.landed.includes(child2No)) {
      return { outcome: fail('tick3-rebuilt-children-did-not-land', tick3) };
    }
    const postStatus = await readLandStatusJson(makeDeps);
    if (postStatus.latest.some((r) => r.cls === 'base-not-main')) {
      return { outcome: fail('post-status-base-not-main-refuse', postStatus.latest) };
    }
    const triagePol = livePrTriagePolicy()!;
    const triageOut = triageRows([
      {
        pr: orphanChildNo,
        head: hx(seed, orphanChildNo),
        base: closedBranch,
        draft: true,
        title: `orphan ${orphanChildNo}`,
        labels: [],
        headAt: { at: nowMs - 3_600_000, source: 'commit' },
        held: false,
        green: 'LIGHT_PASS_NOT_FULL_GATE',
        olderReceipt: false,
        redSteps: [],
        landRefusals: [],
        cell: null,
        baseState: 'closed',
        basePr: closedBaseNo,
      },
    ], triagePol, nowMs);
    if (triageOut[0]?.cls !== 'candidate' || triageOut.some((r) => r.incident === 'base-not-main')) {
      return { outcome: fail('triage-closed-base-not-candidate', triageOut) };
    }

    return {
      outcome: { ok: true },
      summary: {
        seed,
        engine,
        baseNo,
        retargetedCount: retargetedAtMs.size,
        rebuiltCount: rebuiltPrs.length,
        closeCandidates: tick1.closeCandidates?.length ?? 0,
        statusBaseNotMainRefuses: postStatus.latest.filter((r) => r.cls === 'base-not-main').length,
      },
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LAND-STACK-BASE-WAIT',
    title: 'Stacked PRs classify as waits-on-base (0 base-not-main refuse, 0 incidents), auto-retarget to main + rebuild <=10m after base lands, closed base emits close-candidate card',
    async run(ctx) {
      const res = await runLandStackBaseWaitSeed(ctx.seed, ctx.engine);
      if (!res.outcome.ok) return res.outcome;
      ctx.recorder.event('land-stack-base-wait:done', {
        scenario: ctx.scenarioId,
        ...(res.summary ?? {}),
      });
      return { ok: true };
    },
  },
];
