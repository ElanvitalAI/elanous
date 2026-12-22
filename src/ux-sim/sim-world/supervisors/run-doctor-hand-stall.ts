// SIM-WORLD supervisors · RUN-DOCTOR-HAND-STALL-OWNER (0.4.3 P0 · RUN-DOCTOR):
// Injects 3 stalled hands concurrently across seeds 1-5 & both engines (legacy + graph):
//   1) approval prompt (safe temp rm) -> OP receipt within 10m, 0 keys typed into approval pane
//   2) judge / decision wait (JUD) -> retarget within 10m
//   3) maintenance host wait (GUARDIAN) -> retarget + GUARDIAN deadline card + OP escalation past deadline
// Verifies loop-view (loop dump) KPIs (`hand_stall_p50_min`, `stalled_hands_over_10m`), restart mark persistence,
// resolution to operational `stalled_hands_over_10m === 0`, and dump-read failure -> unknown (`null`) KPI (no false 0).
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readHandStallPolicy, type ApprovalRequest, type HandView } from '../../../kit/hand-stall/index.js';
import { readScreenSignatures } from '../../../kit/tab-health/index.js';
import { createBody, type HandStallRow, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { collectLoopView, loadLoopViewPolicy } from '../../../loop-agent/v3/loop-view.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

type GitRead = (args: string[]) => string;
const readGit: GitRead = args => execFileSync('git', args, { encoding: 'utf8' }).trimEnd();

/** Inspect one immutable main revision; fail closed if the traced restart path changes. */
export function recordStaleBuildMainCheck(
  record: (data: Readonly<Record<string, unknown>>) => void,
  read: GitRead = readGit,
): void {
  const mainSha = read(['rev-parse', 'origin/main']).trim();
  if (!/^[0-9a-f]{40}$/i.test(mainSha)) throw new Error('invalid origin/main SHA');
  const owner = 'src/loop-agent/bodies/run-doctor.ts';
  const source = read(['show', `${mainSha}:${owner}`]);
  if (!/r\.elanKind === 'stale-build'[^\n]*action: 'restart-hand'/.test(source) ||
      !/elan\.restart\(s\.seat, s\.address, ctx\.now\)/.test(source)) {
    throw new Error('main stale-build restart path not found');
  }
  const restart = source.match(/async restart\(seatId, paneAddress, now\)\s*\{([\s\S]*?)\n\s*\},/);
  const delegate = restart?.[1]?.match(/const \{ liveTabHealthDeps \} = await import\('([^']+)'\)/)?.[1];
  if (!delegate || !/liveTabHealthDeps\(/.test(restart![1]!) || !/th\.restart\(seatId,/.test(restart![1]!)) {
    throw new Error('main restart delegate not found');
  }
  const restartDelegate = resolve('/', 'src/loop-agent/bodies', delegate).slice(1).replace(/\.js$/, '.ts');
  if (restartDelegate !== 'src/loop-agent/v3/tab-health-kind.ts') throw new Error(`unexpected restart delegate: ${restartDelegate}`);
  const delegateSource = read(['show', `${mainSha}:${restartDelegate}`]);
  if (!/export function liveTabHealthDeps\(/.test(delegateSource) || !/async restart\(seat, v, now\)/.test(delegateSource)) {
    throw new Error('main restart delegate implementation not found');
  }
  record({ mainSha, owner, restartDelegate, parentDoneWhen: 'unverified: install update and MBP rail ledger not observed' });
}

async function runRunDoctorHandStall(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), `sim-rd-hand-stall-${ctx.engine}-s${ctx.seed}-`));
  try {
    const T0 = Date.UTC(2026, 11, 1, 11, ctx.seed, 0);
    const minAgo = (m: number): number => T0 - m * 60_000;
    const card = loadCard('run-doctor');
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, speak: () => {}, llm: null };

    const safeReq: ApprovalRequest = {
      mailId: 9100 + ctx.seed,
      seat: 'HAND-01',
      command: `T=/tmp/adm-s${ctx.seed} && rm -rf "$T"`,
      reason: 'destructive: recursive rm outside temp dirs ($T)',
      atMs: minAgo(2),
    };
    let currentViews: HandView[] | null = [
      { seat: 'HAND-01', address: 'node-a:w/t/p01', status: { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', since: minAgo(2) }, approval: safeReq },
      { seat: 'HAND-02', address: 'node-a:w/t/p02', activity: 'idle', hand: { id: 7200 + ctx.seed, owner: 'JUD', sinceMs: minAgo(12) } },
      { seat: 'HAND-03', address: 'node-a:w/t/p03', activity: 'idle', block: { cell: 'HOST-MAINT', on: 'GUARDIAN', sinceMs: minAgo(12) } },
    ];

    const receipts: number[] = [];
    const typed: string[] = [];
    const cards: Array<{ key: string; to: string; body: string }> = [];
    const ledger: HandStallRow[] = [];
    const kpiFile = join(agentHome(root, card.id), 'hand-stall-kpi.json');

    const deps: RunDoctorDeps = {
      redGates: () => [],
      greens: () => new Map(),
      failedRuns: () => [],
      hosts: () => ['node-b'],
      inflight: () => false,
      diagnoses: () => [],
      writeDiagnosis: () => {},
      recordRunVisit: () => {},
      retries: () => [],
      retry: () => ({ ok: false, line: 'none' }),
      recordRetry: () => {},
      continueHand: async (address) => {
        typed.push(address);
        return { ok: true, line: 'sent' };
      },
      handStall: {
        policy: () => readHandStallPolicy(),
        views: async () => currentViews,
        recheck: async () => ({ ok: true, why: '대기 중' }),
        approve: async (req) => {
          receipts.push(req.mailId);
          return { ok: true, line: `#${req.mailId} accepted` };
        },
        post: (key, to, body) => {
          if (cards.some(c => c.key === key)) return null;
          cards.push({ key, to, body });
          return 600 + cards.length;
        },
        record: (row) => {
          ledger.push(row);
        },
        recordKpi: (row) => {
          mkdirSync(agentHome(root, card.id), { recursive: true });
          writeFileSync(kpiFile, `${JSON.stringify(row)}\n`);
          return { ok: true, line: `hand-stall-kpi p50=${row.p50Min ?? '?'}m over10=${row.over10 ?? '?'} total=${row.total ?? '?'}` };
        },
      },
    };

    const body1 = createBody({ stateRoot: root, card }, deps);
    // Tick 1: safe approval receipt (0 keys into approval pane) + retarget for JUD & GUARDIAN waits
    await tickAgent(card, body1, ports, new Date(T0));
    if (receipts.length !== 1 || receipts[0] !== safeReq.mailId) {
      return fail('safe-approval-receipt-mismatch', { receipts, expected: safeReq.mailId });
    }
    if (typed.includes('node-a:w/t/p01')) {
      return fail('typed-into-approval-pane', { typed });
    }
    if (JSON.stringify([...typed].sort()) !== JSON.stringify(['node-a:w/t/p02', 'node-a:w/t/p03'])) {
      return fail('retarget-targets-mismatch', { typed });
    }

    // Tick 2: GUARDIAN maintenance-host deadline card + loop-view KPI display
    await tickAgent(card, body1, ports, new Date(T0 + 60_000));
    if (!cards.some(c => c.to === 'GUARDIAN' && c.key.includes('HAND-03'))) {
      return fail('missing-guardian-deadline-card', { cards });
    }
    const kpiBefore = JSON.parse(readFileSync(kpiFile, 'utf8')) as { p50Min: number; over10: number; total: number };
    if (kpiBefore.p50Min !== 13 || kpiBefore.over10 !== 2 || kpiBefore.total !== 3) {
      return fail('kpi-snapshot-mismatch', kpiBefore);
    }
    const view1 = collectLoopView({
      cardsRoot: resolve(import.meta.dir, '../../../../graphs/loop-agents'),
      stateRoot: root,
      target: 'run-doctor',
      now: new Date(T0 + 60_000),
      policy: loadLoopViewPolicy(),
    });
    const kpiLines1 = view1.kpis.map(k => k.line);
    if (
      !kpiLines1.includes('hand_stall_p50_min 13 분 (목표 ≤ 10) 위반') ||
      !kpiLines1.includes('stalled_hands_over_10m 2 손 (목표 ≤ 0) 위반')
    ) {
      return fail('loop-view-kpi-mismatch', { kpiLines1 });
    }

    // Restart mid-wait: marks persist (no duplicate GUARDIAN card), then escalates to OP past 30m deadline
    const body2 = createBody({ stateRoot: root, card }, deps);
    await tickAgent(card, body2, ports, new Date(T0 + 5 * 60_000));
    if (cards.filter(c => c.to === 'GUARDIAN' && c.key.includes('HAND-03')).length !== 1) {
      return fail('duplicate-guardian-card-after-restart', { cards });
    }
    await tickAgent(card, body2, ports, new Date(T0 + 35 * 60_000));
    if (!cards.some(c => c.to === 'OP' && c.key.includes('HAND-03') && c.key.endsWith(':escalate'))) {
      return fail('missing-op-escalation-card', { cards });
    }
    if (!ledger.some(l => l.action === 'escalate-stall' && l.seat === 'HAND-03' && l.ok)) {
      return fail('missing-escalation-ledger-row', { ledger });
    }

    // Resolution tick: all 3 hands working -> operational stalled_hands_over_10m === 0
    const TResolved = T0 + 40 * 60_000;
    currentViews = [
      { seat: 'HAND-01', address: 'node-a:w/t/p01', status: { state: 'WORKING', since: T0 }, activity: 'working', lastOutputAtMs: TResolved - 30_000 },
      { seat: 'HAND-02', address: 'node-a:w/t/p02', status: { state: 'WORKING', since: T0 }, activity: 'working', lastOutputAtMs: TResolved - 30_000 },
      { seat: 'HAND-03', address: 'node-a:w/t/p03', status: { state: 'WORKING', since: T0 }, activity: 'working', lastOutputAtMs: TResolved - 30_000 },
    ];
    await tickAgent(card, body2, ports, new Date(TResolved));
    const kpiAfter = JSON.parse(readFileSync(kpiFile, 'utf8')) as { p50Min: number; over10: number; total: number };
    if (kpiAfter.over10 !== 0 || kpiAfter.p50Min !== 0 || kpiAfter.total !== 0) {
      return fail('resolved-kpi-not-zero', kpiAfter);
    }
    const view2 = collectLoopView({
      cardsRoot: resolve(import.meta.dir, '../../../../graphs/loop-agents'),
      stateRoot: root,
      target: 'run-doctor',
      now: new Date(TResolved),
      policy: loadLoopViewPolicy(),
    });
    if (!view2.kpis.some(k => k.line === 'stalled_hands_over_10m 0 손 (목표 ≤ 0) 충족')) {
      return fail('resolved-loop-view-not-met', { lines: view2.kpis.map(k => k.line) });
    }

    // Failure path: dump read failure writes null KPI (never false 0)
    currentViews = null;
    const obsFail = await withPolicies(card.policies, async () =>
      body2.observe({ now: new Date(TResolved + 60_000), card, state: memory.readState(), recall: null, level: 'live' }),
    );
    const kpiFail = JSON.parse(readFileSync(kpiFile, 'utf8')) as { p50Min: number | null; over10: number | null; total: number | null };
    if (!obsFail.facts.includes('손 상태 읽기 실패(모름)') || kpiFail.p50Min !== null || kpiFail.over10 !== null) {
      return fail('dump-read-failure-kpi-not-null', { facts: obsFail.facts, kpiFail });
    }

    // Failure path: receipt ledger write failure -> action reports failed (not acted), no mark, no success receipt
    const wfRoot = join(root, 'receipt-write-fail');
    const wfMem = fileAgentMemory(wfRoot, card.id, card.supervisor);
    const wfPorts: AgentPorts = { memory: wfMem, post: () => 1, beat: () => {}, speak: () => {}, llm: null };
    const wfLedger: HandStallRow[] = [];
    const wfViews: HandView[] = [
      {
        seat: 'HAND-09',
        address: 'node-a:w/t/p09',
        status: { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', since: minAgo(3) },
        approval: { mailId: 9300 + ctx.seed, seat: 'HAND-09', command: `T=/tmp/wf-s${ctx.seed} && rm -rf "$T"`, reason: 'destructive: recursive rm outside temp dirs ($T)', atMs: minAgo(3) },
      },
      { seat: 'HAND-10', address: 'node-a:w/t/p10', activity: 'idle', hand: { id: 7300 + ctx.seed, owner: 'JUD', sinceMs: minAgo(15) } },
    ];
    const wfDeps: RunDoctorDeps = {
      ...deps,
      continueHand: async () => ({ ok: true, line: 'sent' }),
      handStall: {
        ...deps.handStall!,
        views: async () => wfViews,
        approve: async (req) => ({ ok: true, line: `#${req.mailId} accepted` }),
        post: () => 701,
        record: () => {
          throw new Error('ENOSPC: simulated receipt ledger write failure');
        },
        recordKpi: () => ({ ok: true, line: 'ok' }),
      },
    };
    const wfRep = await tickAgent(card, createBody({ stateRoot: wfRoot, card }, wfDeps), wfPorts, new Date(T0));
    // `elan:resolve` (#42228) and `doctor:open-red` (#48712) are observation marks written during `observe()` whatever the actions
    // did; they hold no action key, so they never suppress the retry. Every other mark = an action mark → must be 0.
    const wfMarks = Object.keys(wfMem.readState().marks ?? {}).filter((k) => k !== 'elan:resolve' && k !== 'doctor:open-red');
    if (wfRep.acted.length !== 0 || wfLedger.length !== 0 || wfMarks.length !== 0) {
      return fail('receipt-write-failure-not-fail-closed', { acted: wfRep.acted, wfLedger, wfMarks });
    }

    // Edge & guard: unsafe destructive approval never auto-approved (0 keys, OP card) + silent hand -> DSP card
    const edgeRoot = join(root, 'edge-guard');
    const edgeMem = fileAgentMemory(edgeRoot, card.id, card.supervisor);
    const edgePorts: AgentPorts = { memory: edgeMem, post: () => 1, beat: () => {}, speak: () => {}, llm: null };
    const edgeApproved: number[] = [];
    const edgeTyped: string[] = [];
    const edgeCards: Array<{ key: string; to: string; body: string }> = [];
    const edgeLedger: HandStallRow[] = [];
    const edgeViews: HandView[] = [
      {
        seat: 'HAND-11',
        address: 'node-a:w/t/p11',
        status: { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', since: minAgo(8) },
        approval: { mailId: 9400 + ctx.seed, seat: 'HAND-11', command: 'rm -rf /var/important', reason: 'destructive: recursive rm outside temp dirs', atMs: minAgo(8) },
      },
      { seat: 'HAND-12', address: 'node-a:w/t/p12', activity: 'working', lastOutputAtMs: minAgo(25) },
    ];
    const edgeDeps: RunDoctorDeps = {
      ...deps,
      continueHand: async (address) => {
        edgeTyped.push(address);
        return { ok: true, line: 'sent' };
      },
      handStall: {
        ...deps.handStall!,
        views: async () => edgeViews,
        approve: async (req) => {
          edgeApproved.push(req.mailId);
          return { ok: true, line: `#${req.mailId} accepted` };
        },
        post: (key, to, body) => {
          if (edgeCards.some(c => c.key === key)) return null;
          edgeCards.push({ key, to, body });
          return 800 + edgeCards.length;
        },
        record: (row) => {
          edgeLedger.push(row);
        },
        recordKpi: () => ({ ok: true, line: 'ok' }),
      },
    };
    const edgeBody = createBody({ stateRoot: edgeRoot, card }, edgeDeps);
    await tickAgent(card, edgeBody, edgePorts, new Date(T0));
    await tickAgent(card, edgeBody, edgePorts, new Date(T0 + 60_000));
    if (edgeApproved.length !== 0 || edgeTyped.includes('node-a:w/t/p11')) {
      return fail('unsafe-approval-auto-acted', { edgeApproved, edgeTyped });
    }
    if (!edgeCards.some(c => c.to === 'OP' && c.key.includes('HAND-11'))) {
      return fail('unsafe-approval-missing-op-card', { edgeCards });
    }
    if (!edgeCards.some(c => c.to === 'DSP' && c.key.includes('HAND-12'))) {
      return fail('silent-hand-missing-dsp-card', { edgeCards });
    }

    // The synthetic screen exercises the current body; main source is independently inspected below.
    const staleRoot = join(root, 'stale-build');
    const staleRestarts: string[] = [];
    const staleCards: string[] = [];
    const staleLedger: HandStallRow[] = [];
    const staleDeps: RunDoctorDeps = {
      ...deps,
      handStall: {
        ...deps.handStall!,
        views: async () => [{ seat: 'HAND-12', address: 'mbp:w3:p1', host: 'mbp',
          status: { state: 'WORKING', since: minAgo(5) }, activity: 'working', lastOutputAtMs: minAgo(1),
          screen: 'tests 412 pass\n⟳ 재기동 필요 (새 판 5e1f)\n' }],
        post: (_key, to) => { staleCards.push(to); return 1; },
        record: row => { staleLedger.push(row); },
        recordKpi: () => ({ ok: true, line: 'kpi' }),
      },
      elan: {
        unobserved: async () => [],
        signatures: () => readScreenSignatures(),
        restart: async (seat, address) => { staleRestarts.push(`${seat}:${address}`); return { ok: true, line: 'same-session restart' }; },
        release: () => ({ ok: false, line: 'unexpected release' }),
      },
    };
    const stalePorts: AgentPorts = { ...ports, memory: fileAgentMemory(staleRoot, card.id, card.supervisor) };
    await tickAgent(card, createBody({ stateRoot: staleRoot, card }, staleDeps), stalePorts, new Date(T0));
    if (JSON.stringify(staleRestarts) !== JSON.stringify(['HAND-12:mbp:w3:p1']) ||
        JSON.stringify(staleLedger.map(row => `${row.action}:${row.seat}:${row.ok}`)) !== JSON.stringify(['restart-hand:HAND-12:true']) ||
        staleCards.length !== 0) {
      return fail('stale-build-owner-mismatch', { staleRestarts, staleLedger, staleCards });
    }
    recordStaleBuildMainCheck(main => ctx.recorder.event('stale-build-main-check', {
      cell: 'MBP-HAND-STALE-BUILD-AUTOHEAL-1', ...main,
      restarts: staleRestarts,
      actions: staleLedger.map(row => `${row.action}:${row.seat}:${row.ok}`),
      decisionCards: staleCards,
    }));
    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-RUN-DOCTOR-HAND-STALL',
    title: 'Run-doctor hand-stall owner: approval, decision/judge, and GUARDIAN maintenance host waits -> receipt/retarget/cards/loop-view KPIs/escalation/zero over-10m',
    run: runRunDoctorHandStall,
  },
];
