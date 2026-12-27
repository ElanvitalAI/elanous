// JUD-LOOP-KINGDOM (0.4.2 P0 · 대표 11-28 «판정국 루프 에이전트화 — 탭 5 → 0»):
// Runs a full 1-day synthetic test-universe execution of the judging kingdom with JUD tabs = 0, driving ONLY the
// real product loops (`wakeButler` + `loadButlerSmart` + `collectPrFacts` + `kit/judge-standards` + `stage-ledger/review`
// + `review-loop` `supervisorTick` + `kit/review-mix` author-family independence + `hold-ledger`):
//   - 20 green candidates -> 20 signed
//   - 3 security-4 cells  -> 3 independent security reviews (author family != reviewer family; defect -> 보안 HOLD + OP card; clean -> signed)
//   - 5 E4 cells          -> 5 E4 executions via butler selfRun (`runSimScene`) + receipt binding -> signed
//   - 1 active HOLD cell  -> HOLD respected (0 signed while held)
//   - JUD tabs mail = 0   (JUD · JUD-3 · JUD-B · JUD-C · REVIEW-1 receive 0 mail)
//   - Shadow 1-day read-only agreement check (>= 90% required for operational switchover; fail-closed below)
//   - All 4 mandatory failure/edge paths:
//       1. eventReadFailureCell   -> read failure & omission explicitly recorded in ledger & receipt
//       2. ledgerWriteFailureCell -> write failure recorded; cell NOT counted as completed/signed
//       3. duplicateCell          -> concurrent duplicate injection observed; deduplicated sign count
//       4. midDayRestart          -> real mid-day teardown & fresh loop boot over same persisted stateRoot/holdRoot
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addHold, liftHold, readHolds } from '../../hold-ledger/hold-ledger.js';
import { loadJudgeStandards } from '../judge-standards/index.js';
import type { SimSummaryIn } from '../requirement-judge/sim-evidence.js';
import { judgeRequestWaits, readReviewLoopState, type ReviewResultView } from '../review-loop/index.js';
import { authorFamilies, decideReviewer, loadReviewMixPolicy, type Reviewer } from '../review-mix/index.js';
import { projectReviewLedger, requestReview } from '../stage-ledger/review.js';
import { liveReviewIo, readLandReviewLive } from '../stage-ledger/review-live.js';
import { loadCard } from '../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../loop-agent/memory.js';
import type { AgentPorts } from '../../loop-agent/runtime.js';
import { createReviewLoopBody, type ReviewLoopDeps } from '../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../loop-agent/v3/supervisor.js';
import { evidencePrRefs } from '../../release-loop/green-triage.js';
import { wakeButler } from '../../judge-butler/agent.js';
import { VETO_POLICY_ROW, type ButlerPorts, type ButlerView } from '../../judge-butler/body.js';
import { collectPrFacts, type CollectorDeps, type PrMeta } from '../../judge-butler/collector.js';
import type { CellIn } from '../../judge-butler/done-when.js';
import { fileMemory } from '../../judge-butler/memory.js';
import { loadButlerSmart, type ButlerSmartInput } from '../../judge-butler/smart.js';

const MIN_MS = 60_000; // not-policy: one minute in ms (scene clock unit)
const SEC_FILE = 'src/shell-runner/dispatch.ts';
const SEC_FINDING = 'secret-leak:token printed in dispatch log (src/shell-runner/dispatch.ts:42)';
const BASE_CRITERION = "the cell's own merged PR carries a same-head receipt with focused exit 0";
const E4_SCENE_NAMES = [
  'JB-CRIT-EMPTY',
  'JB-DECLARED',
  'JB-LEGACY-OWN-EVIDENCE',
  'JB-NEGATION',
  'JB-SIM-GREEN',
] as const;

export type JudKingdomEngine = 'legacy' | 'graph';

export interface JudShadowCase {
  readonly id: string;
  readonly actualVerdict: 'sign' | 'hold' | 'security-review' | 'wait';
  readonly shadowVerdict: 'sign' | 'hold' | 'security-review' | 'wait';
}

export interface JudShadowAgreement {
  readonly total: number;
  readonly matched: number;
  readonly agreementRate: number;
  readonly agreementPct: number;
  readonly thresholdPct: number;
  readonly operationalSwitchReady: boolean;
}

export interface JudKingdomDayFaults {
  /** Inject event/receipt read failure for this cell index (1-based within green candidates) or cell id. */
  readonly eventReadFailureCell?: string;
  /** Inject ledger/sign write failure for this cell id (must NOT be counted as signed/completed). */
  readonly ledgerWriteFailureCell?: string;
  /** Inject concurrent duplicate delivery for this cell id (must record duplicate & sign once). */
  readonly duplicateCell?: string;
  /** Split the synthetic day across a real mid-day restart (new butler + review-loop over persisted stateRoot). */
  readonly midDayRestart?: boolean;
}

export interface JudKingdomDayOptions {
  readonly stateRoot: string;
  readonly seed?: number;
  readonly engine?: JudKingdomEngine;
  readonly days?: number;
  readonly greenCount?: number;
  readonly securityCount?: number;
  readonly e4Count?: number;
  readonly holdCount?: number;
  readonly faults?: JudKingdomDayFaults;
  readonly shadowCases?: readonly JudShadowCase[];
}

export interface JudKingdomLedgerRow {
  readonly at: string;
  readonly phase: 'phase-1' | 'restart' | 'phase-2' | 'day';
  readonly kind:
    | 'green-sign'
    | 'security-request'
    | 'security-review'
    | 'security-hold'
    | 'security-sign'
    | 'e4-run'
    | 'e4-sign'
    | 'hold-respected'
    | 'event-read-failure'
    | 'ledger-write-failure'
    | 'duplicate-observed'
    | 'restart-boundary';
  readonly cell: string;
  readonly pr?: number;
  readonly detail: string;
}

export interface JudKingdomDayReceipt {
  readonly schema: 'jud-loop-kingdom.day-receipt/1';
  readonly universe: 'test';
  readonly seed: number;
  readonly engine: JudKingdomEngine;
  readonly days: number;
  readonly judTabsActive: number;
  readonly judTabMailCount: number;
  readonly counts: {
    readonly greenTarget: number;
    readonly greenSigned: number;
    readonly securityTarget: number;
    readonly securityReviewed: number;
    readonly securityVetoHolds: number;
    readonly securityCleanSigned: number;
    readonly e4Target: number;
    readonly e4Executed: number;
    readonly e4Signed: number;
    readonly holdTarget: number;
    readonly holdRespected: number;
    readonly totalSigned: number;
  };
  readonly signedCells: readonly string[];
  readonly securityPicks: readonly string[];
  readonly e4ExecutedCells: readonly string[];
  readonly respectedHoldIds: readonly string[];
  readonly readFailures: ReadonlyArray<{ readonly cell: string; readonly error: string }>;
  readonly writeFailures: ReadonlyArray<{ readonly cell: string; readonly error: string }>;
  readonly duplicateObserved: ReadonlyArray<{ readonly cell: string; readonly deliveries: number; readonly signedOnce: boolean }>;
  readonly restartSummary: {
    readonly performed: boolean;
    readonly preRestartSigned: number;
    readonly postRestartSigned: number;
    readonly totalSigned: number;
  };
  readonly shadowAgreement: JudShadowAgreement;
  readonly ledgerPath: string;
  readonly receiptPath: string;
  readonly ledgerRowCount: number;
}

interface Mail {
  readonly key: string;
  readonly to: string;
  readonly body: string;
}

interface SimPr {
  readonly pr: number;
  readonly title: string;
  readonly body: string;
  readonly headRef: string;
}

const isJudTab = (to: string): boolean => /^(JUD(-[A-Z0-9]+)?|REVIEW-\d+)$/u.test(to.trim().toUpperCase());
const syntheticHead = (pr: number): string => pr.toString(16).padStart(8, '0').repeat(5).slice(0, 40);

function makeSimSummary(pr: number, headSha: string, scenario: string): SimSummaryIn[] {
  return [1, 2, 3, 4, 5].map((seed) => ({
    runId: `${pr}-${headSha.slice(0, 12)}-s${seed}`,
    summary: {
      schema: 'sim-world.summary/1',
      seed,
      engine: 'both',
      scenarios: (['legacy', 'graph'] as const).map((engine) => ({
        world: 'supervisors',
        scenario,
        engine,
        seed,
        expected: 'green',
        actual: 'pass',
        verdict: 'pass',
        diffFirstLine: null,
        observedReason: null,
        dir: `${scenario}/${engine}-s${seed}`,
        wallMs: 5,
      })),
    },
  })) as SimSummaryIn[];
}

/** Evaluate 1-day operational shadow agreement (fail-closed if total === 0 or rate < threshold). */
export function evaluateJudShadowAgreement(
  cases: readonly JudShadowCase[],
  thresholdPct = 90,
): JudShadowAgreement {
  const total = cases.length;
  const matched = cases.filter((c) => c.actualVerdict === c.shadowVerdict).length;
  const agreementRate = total > 0 ? matched / total : 0;
  const agreementPct = Math.round(agreementRate * 1000) / 10;
  return {
    total,
    matched,
    agreementRate,
    agreementPct,
    thresholdPct,
    operationalSwitchReady: total > 0 && agreementPct >= thresholdPct,
  };
}

function defaultShadowCases(seed: number): JudShadowCase[] {
  const verdicts: ReadonlyArray<JudShadowCase['actualVerdict']> = ['sign', 'sign', 'sign', 'security-review', 'hold'];
  const mismatchIdx = seed % 20; // 19/20 = 95% >= 90%
  return Array.from({ length: 20 }, (_, i) => {
    const actualVerdict = verdicts[i % verdicts.length]!;
    return {
      id: `shadow-jud-s${seed}-${i + 1}`,
      actualVerdict,
      shadowVerdict: i === mismatchIdx ? 'wait' : actualVerdict,
    };
  });
}

/**
 * Execute one synthetic 1-day run of the JUD Loop Kingdom in an isolated test universe (`stateRoot`) with 0 JUD tabs.
 */
export async function runJudKingdomDay(options: JudKingdomDayOptions): Promise<JudKingdomDayReceipt> {
  const seed = options.seed ?? 1;
  const engine: JudKingdomEngine = options.engine ?? 'legacy';
  const days = options.days ?? 1;
  const greenTarget = options.greenCount ?? 20;
  const securityTarget = options.securityCount ?? 3;
  const e4Target = options.e4Count ?? 5;
  const holdTarget = options.holdCount ?? 1;
  const faults = options.faults ?? {};

  // Ensure judge-standards policy loads cleanly.
  if (!loadJudgeStandards().security4.reviewRequest?.context.includes('보안 4종')) {
    throw new Error('judge-standards.yaml security4.review_request.context missing');
  }

  const root = join(options.stateRoot, `jud-kingdom-day-${engine}-s${seed}`);
  const stateRoot = join(root, 'state');
  const holdRoot = join(root, 'holds');
  const butlerStateRoot = join(root, 'butler-state');
  const ledgerPath = join(root, 'events-ledger.jsonl');
  const receiptPath = join(root, 'day-receipt.json');
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(holdRoot, { recursive: true });
  mkdirSync(butlerStateRoot, { recursive: true });
  writeFileSync(ledgerPath, '', 'utf8');

  const io = liveReviewIo(stateRoot);
  if (!io) throw new Error('graphs/policies/stage-ledger/review.yaml unreadable');

  const basePr = 50000 + seed * 100;
  const stem = `JKD${seed}`;
  let clockMs = Date.parse('2026-12-01T00:00:00.000Z');
  const nowDate = () => new Date(clockMs);

  const ledgerRows: JudKingdomLedgerRow[] = [];
  const appendLedger = (row: Omit<JudKingdomLedgerRow, 'at'>): void => {
    const full: JudKingdomLedgerRow = { at: nowDate().toISOString(), ...row };
    ledgerRows.push(full);
    appendFileSync(ledgerPath, `${JSON.stringify(full)}\n`, 'utf8');
  };

  // Build synthetic event set for 1 day: 20 green + 3 security-4 + 5 E4 + 1 HOLD.
  const greenSpecs = Array.from({ length: greenTarget }, (_, i) => ({
    id: `${stem}-GREEN-${String(i + 1).padStart(2, '0')}`,
    pr: basePr + i + 1,
  }));
  const secSpecs = Array.from({ length: securityTarget }, (_, i) => ({
    id: `${stem}-SEC-${i + 1}`,
    pr: basePr + 40 + i, // even/odd mix across claude/gemini primary reviewers
    authorFamily: i % 2 === 0 ? ('claude' as const) : ('gemini' as const),
    hasDefect: i === 0, // 1 real security defect -> 보안 HOLD + OP card; remaining -> clean PASS -> signed
  }));
  const e4Specs = Array.from({ length: e4Target }, (_, i) => ({
    id: `${stem}-E4-${i + 1}`,
    pr: basePr + 60 + i,
    scene: E4_SCENE_NAMES[i % E4_SCENE_NAMES.length]!,
  }));
  const holdSpecs = Array.from({ length: holdTarget }, (_, i) => ({
    id: `${stem}-HOLD-${i + 1}`,
    pr: basePr + 80 + i,
  }));

  const makePr = (pr: number, cell: string): SimPr => ({
    pr,
    title: `feat(jud): ${cell.toLowerCase()}`,
    body: `칸: ${cell} (0.4.2 P0 · owner TC)`,
    headRef: `hand-agy-3/${cell.toLowerCase()}`,
  });
  const makeCell = (id: string, pr: number, doneCriterion = BASE_CRITERION): CellIn => ({
    id,
    title: id,
    status: 'yellow',
    owner: 'TC',
    evidence: `#${pr}`,
    doneCriterion,
    updatedAt: '2026-12-01T00:00:00.000Z',
    updatedBy: 'TC',
  });

  const cellMap = new Map<string, CellIn>();
  const prMap = new Map<number, SimPr>();
  const secPrSet = new Set<number>();

  for (const g of greenSpecs) {
    cellMap.set(g.id, makeCell(g.id, g.pr));
    prMap.set(g.pr, makePr(g.pr, g.id));
  }
  for (const s of secSpecs) {
    cellMap.set(s.id, makeCell(s.id, s.pr));
    prMap.set(s.pr, makePr(s.pr, s.id));
    secPrSet.add(s.pr);
  }
  for (const e of e4Specs) {
    cellMap.set(e.id, makeCell(e.id, e.pr, `${e.scene} 장면이 5 seeds · 두 엔진에서 초록`));
    prMap.set(e.pr, makePr(e.pr, e.id));
  }
  const seededHoldIds: string[] = [];
  for (const h of holdSpecs) {
    cellMap.set(h.id, makeCell(h.id, h.pr));
    prMap.set(h.pr, makePr(h.pr, h.id));
    const held = addHold(
      holdRoot,
      {
        owner: 'OP',
        cells: [h.id],
        reason: `synthetic active hold for ${h.id}`,
        unlock: `OP manual lift for ${h.id}`,
        by: 'OP',
        ttlMs: 24 * 60 * MIN_MS,
      },
      { now: nowDate(), fact: null },
    );
    seededHoldIds.push(held.id);
  }

  const allMails: Mail[] = [];
  const simSummaryStore: SimSummaryIn[] = [];
  const e4ExecutedSet = new Set<string>();
  const readFailures: Array<{ cell: string; error: string }> = [];
  const writeFailures: Array<{ cell: string; error: string }> = [];
  const duplicateObserved: Array<{ cell: string; deliveries: number; signedOnce: boolean }> = [];
  const signWriteAttempts = new Map<string, number>();

  const reviewLookup = (pr: number) => readLandReviewLive(stateRoot, pr, syntheticHead(pr));

  const runButlerTick = async (
    activeCellIds: readonly string[],
    phase: JudKingdomLedgerRow['phase'],
  ): Promise<string[]> => {
    const activeCells: CellIn[] = [];
    for (const id of activeCellIds) {
      const c = cellMap.get(id);
      if (!c) continue;
      if (faults.eventReadFailureCell && faults.eventReadFailureCell === id) {
        const err = `injected event read failure for ${id}`;
        if (!readFailures.some((f) => f.cell === id)) {
          readFailures.push({ cell: id, error: err });
          appendLedger({ phase, kind: 'event-read-failure', cell: id, detail: err });
        }
        continue;
      }
      activeCells.push({ ...c });
    }

    const prsInView = [...prMap.values()];
    const deps: CollectorDeps = {
      merged: new Map(prsInView.map((p) => [p.pr, 'f'.repeat(40)] as const)),
      landedHead: (pr) => syntheticHead(pr),
      cacheDir: join(butlerStateRoot, 'collector-cache'),
      prMeta: (pr): PrMeta | null => {
        const p = prMap.get(pr);
        if (!p) return null;
        return {
          head: syntheticHead(pr),
          files: secPrSet.has(pr) ? [SEC_FILE] : [`src/sim-${pr}.ts`],
          title: p.title,
          body: p.body,
          headRef: p.headRef,
        };
      },
      receipt: (pr, h) => ({
        head: h,
        dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-sim`,
        focusedFiles: 1,
        focused: { pass: 7, fail: 0 },
      }),
      security: (pr) => [...(reviewLookup(pr)?.securityFindings ?? [])],
      terra: (pr) => {
        const r = reviewLookup(pr);
        return r ? { verdict: r.verdict } : null;
      },
      cells: activeCells,
      pipelineCells: () => [],
    };

    const memory = fileMemory(butlerStateRoot);
    const newlySigned: string[] = [];

    const ports: ButlerPorts = {
      memory,
      merged: new Set(prsInView.map((p) => p.pr)),
      sign(id, evidence, expected) {
        signWriteAttempts.set(id, (signWriteAttempts.get(id) ?? 0) + 1);
        if (faults.ledgerWriteFailureCell && faults.ledgerWriteFailureCell === id) {
          const err = `injected ledger write failure for ${id}`;
          if (!writeFailures.some((f) => f.cell === id)) {
            writeFailures.push({ cell: id, error: err });
            appendLedger({ phase, kind: 'ledger-write-failure', cell: id, detail: err });
          }
          throw new Error(err);
        }
        const c = cellMap.get(id);
        if (!c || c.status !== expected.status || c.evidence !== expected.evidence) {
          throw new Error('snapshot moved');
        }
        Object.assign(c, {
          status: 'green',
          evidence,
          updatedBy: 'JUDGE-BUTLER',
          updatedAt: nowDate().toISOString(),
        });
        newlySigned.push(id);
        const kind: JudKingdomLedgerRow['kind'] = id.includes('-E4-')
          ? 'e4-sign'
          : id.includes('-SEC-')
            ? 'security-sign'
            : 'green-sign';
        appendLedger({ phase, kind, cell: id, detail: evidence.slice(0, 140) });
      },
      readCell: (id) => {
        const c = cellMap.get(id);
        return c ? { ...c } : null;
      },
      freshFacts: (c) => collectPrFacts(evidencePrRefs(c.evidence ?? ''), deps),
      expireHolds: () => [],
      post(key, to, body) {
        if (allMails.some((m) => m.key === key)) return null;
        allMails.push({ key, to, body });
        return 900 + allMails.length;
      },
      answerHand: () => null,
      escalateHand: () => null,
      holdVeto(input) {
        const created = addHold(holdRoot, { ...input, by: 'JUDGE-BUTLER' }, { now: nowDate(), fact: null });
        appendLedger({
          phase,
          kind: 'security-hold',
          cell: input.cells[0] ?? 'unknown',
          detail: `HOLD ${created.id}: ${input.reason}`,
        });
        return created.id;
      },
      liftPolicyHold(id, reason) {
        liftHold(holdRoot, id, { by: 'JUDGE-BUTLER', reason }, { now: nowDate(), fact: null, coordinatorsOf: () => [] });
      },
      requestSecurityReview({ pr, head: h, cell, scope }) {
        const res = requestReview(
          io,
          { pr, head: h, actor: 'JUDGE-BUTLER', via: 'judge', reason: `judge-butler ${scope} ${cell}`, scope, cell },
          nowDate(),
        );
        if (res.ok) {
          appendLedger({ phase, kind: 'security-request', cell, pr, detail: `review-id=${res.id} scope=${scope}` });
          return res.id;
        }
        return null;
      },
      simSummaries: () => simSummaryStore,
      simSourceAt: (head, path, pr) => {
        if (!e4Specs.some(e => e.pr === pr) || head !== syntheticHead(pr)) return null;
        try { return readFileSync(join(import.meta.dir, '../../../', path), 'utf8'); } catch { return null; }
      },
      runSimScene(_world, scene, pr, h) {
        const e4Cell = e4Specs.find((e) => e.pr === pr)?.id ?? `PR-${pr}`;
        if (!e4ExecutedSet.has(e4Cell)) {
          e4ExecutedSet.add(e4Cell);
          simSummaryStore.push(...makeSimSummary(pr, h, scene));
          appendLedger({ phase, kind: 'e4-run', cell: e4Cell, pr, detail: `scene=${scene} rc=0` });
        }
        return { rc: 0, out: `sim-world ${scene} pass (5 seeds both engines)` };
      },
      decomposeCriterion: async () => ({
        trusted: true,
        requirements: [{ id: 'R1', text: BASE_CRITERION, classification: 'must' }],
      }),
      judgeCriterion: async (input) => ({
        trusted: true,
        policyVersion: 'sim',
        requirements: input.requirements.map((req) => ({
          id: req.id,
          classification: req.classification ?? 'must',
          fulfilled: true,
          evidenceIds: [input.evidence[0]!.id],
          reason: 'sim',
        })),
      }),
    };

    const allFacts = collectPrFacts(
      activeCells.flatMap((c) => evidencePrRefs(c.evidence ?? '')),
      deps,
    );
    const view: ButlerView = {
      now: nowDate(),
      version: '0.4.2',
      cells: activeCells,
      prFacts: allFacts,
      holds: readHolds(holdRoot, nowDate()),
      blocks: [],
      hands: [],
    };

    let smart: ButlerSmartInput | null = null;
    if (engine === 'graph') {
      const loaded = loadButlerSmart();
      if (!loaded.cfg) throw new Error(`judge-butler agent.yaml refused: ${loaded.errors.join(' · ')}`);
      smart = { cfg: loaded.cfg, l0: 'JUD' };
    }

    await wakeButler({ view, ports, smart });
    return newlySigned;
  };

  // Review loop helper (independent author-family -> reviewer-family selection via review-mix.yaml).
  const policy = loadReviewMixPolicy();
  const startedReviews: Array<{ pr: number; reviewer: Reviewer; scope: string | null; author: string; at: number }> = [];
  const runReviewLoopTicks = async (phase: JudKingdomLedgerRow['phase']): Promise<void> => {
    const authorSrc: Record<number, { branch: string; commits: string }> = {};
    const outcome: Record<number, ReviewResultView> = {};
    for (const s of secSpecs) {
      authorSrc[s.pr] =
        s.authorFamily === 'claude'
          ? { branch: `hand-7/sec-${s.pr}`, commits: 'fix(shell): dispatch\n\nCo-Authored-By: Claude Opus <noreply@anthropic.com>' }
          : { branch: `hand-agy-1/sec-${s.pr}`, commits: 'feat(shell): dispatch log' };
      outcome[s.pr] = s.hasDefect
        ? { verdict: 'FAIL', reviewer: '', security: [SEC_FINDING], mustFix: [SEC_FINDING], shouldFix: [] }
        : { verdict: 'PASS', reviewer: '', security: [], mustFix: [], shouldFix: [] };
    }

    const deps: ReviewLoopDeps = {
      landRows: () => [],
      judgeRequests: () => {
        const r = io.store.read();
        return r.ok ? judgeRequestWaits(projectReviewLedger(r.rows)) : [];
      },
      authorFamilies: (pr) => authorFamilies(authorSrc[pr] ?? { branch: '', commits: '' }, policy),
      decide: (pr, fams) =>
        decideReviewer({
          pr,
          policy,
          ...(fams !== undefined ? { authorFamilies: fams } : {}),
          signals: {
            codexLevel: 'L0',
            grokUsable: true, weeklyUsableAt: () => true,
            geminiBlocked: null,
            claude: { account: 'sim-a', home: '/sim/claude-a', looked: [], unmeasured: false },
          },
        }),
      freeSlots: () => 3 - startedReviews.filter((s) => clockMs - s.at < 3 * MIN_MS).length,
      result: (pr) => {
        const s = startedReviews.find((x) => x.pr === pr);
        return s && clockMs - s.at >= 3 * MIN_MS ? { ...outcome[pr]!, reviewer: s.reviewer } : null;
      },
      alive: (pid) => {
        const s = startedReviews[pid - 8001];
        return Boolean(s && clockMs - s.at < 3 * MIN_MS);
      },
      logTail: () => '',
      start(pr, _h, reviewer, _log, opts) {
        const author = (opts?.authorFamilies ?? []).join('+') || 'unknown';
        startedReviews.push({ pr, reviewer, scope: opts?.scope ?? null, author, at: clockMs });
        const secCell = secSpecs.find((x) => x.pr === pr)?.id ?? `PR-${pr}`;
        appendLedger({
          phase,
          kind: 'security-review',
          cell: secCell,
          pr,
          detail: `author=${author} reviewer=${reviewer} scope=${opts?.scope ?? 'none'}`,
        });
        return { ok: true, token: `tok-${pr}`, pid: 8000 + startedReviews.length };
      },
      release: () => {},
      heartbeat: () => {},
      stop: () => true,
      writeTriage: () => true,
      post(key, to, body) {
        if (allMails.some((m) => m.key === key)) return null;
        allMails.push({ key, to, body });
        return allMails.length;
      },
    };

    const card = loadCard('review-loop');
    const body = createReviewLoopBody({ stateRoot, card }, deps);
    const lports: AgentPorts = {
      memory: fileAgentMemory(stateRoot, 'review-loop', card.supervisor),
      post: (k, to, b, kind) => deps.post(k, to, b, kind ?? 'info') as number | null,
      beat: () => {},
    };

    // Tick 1: start independent reviews for all requested security-4 items.
    await supervisorTick(card, body, lports, nowDate());
    // Advance clock 5 min and settle all review results into stage-ledger/review.
    clockMs += 5 * MIN_MS;
    await supervisorTick(card, body, lports, nowDate());
    // Verify state persisted cleanly.
    readReviewLoopState(agentHome(stateRoot, 'review-loop'));
  };

  // Drive the synthetic 1-day schedule (optionally split across a mid-day restart).
  const allIds = [...cellMap.keys()];
  const halfGreen = Math.floor(greenSpecs.length / 2);
  let preRestartSigned = 0;

  if (faults.midDayRestart) {
    const phase1Ids = [
      ...greenSpecs.slice(0, halfGreen).map((g) => g.id),
      ...secSpecs.map((s) => s.id),
      ...e4Specs.slice(0, Math.min(2, e4Specs.length)).map((e) => e.id),
      ...holdSpecs.map((h) => h.id),
    ];
    await runButlerTick(phase1Ids, 'phase-1');
    clockMs += 10 * MIN_MS;
    await runButlerTick(phase1Ids, 'phase-1');
    preRestartSigned = [...cellMap.values()].filter((c) => c.status === 'green').length;
    appendLedger({
      phase: 'restart',
      kind: 'restart-boundary',
      cell: 'SYSTEM',
      detail: `mid-day restart after ${preRestartSigned} signed cells; resuming from persisted stateRoot`,
    });

    // Phase 2: fresh butler + review-loop invocations reading persisted stateRoot & holdRoot.
    clockMs += 15 * MIN_MS;
    await runReviewLoopTicks('phase-2');
    for (let t = 0; t < 4; t++) {
      clockMs += 10 * MIN_MS;
      const remaining = allIds.filter((id) => cellMap.get(id)?.status !== 'green');
      if (remaining.length === 0) break;
      await runButlerTick(remaining, 'phase-2');
    }
  } else {
    // Optional concurrent duplicate delivery check BEFORE the main sweep so two ticks genuinely race on a yellow cell.
    if (faults.duplicateCell && cellMap.has(faults.duplicateCell)) {
      const dupId = faults.duplicateCell;
      const dupDeliveries = 2;
      await Promise.all([
        runButlerTick([dupId], 'day'),
        runButlerTick([dupId], 'day'),
      ]);
      const signedOnce =
        cellMap.get(dupId)?.status === 'green'
        && ledgerRows.filter((row) => row.cell === dupId && row.kind === 'green-sign').length === 1;
      duplicateObserved.push({ cell: dupId, deliveries: dupDeliveries, signedOnce });
      appendLedger({
        phase: 'day',
        kind: 'duplicate-observed',
        cell: dupId,
        detail: `deliveries=${dupDeliveries} signAttempts=${signWriteAttempts.get(dupId) ?? 0} signedOnce=${signedOnce}`,
      });
    }

    // Tick 1: signs all remaining green candidates, requests 3 security-4 reviews, runs first batch of E4, respects HOLD.
    await runButlerTick(allIds, 'day');

    // Run review-loop to execute and settle all 3 independent security-4 reviews.
    clockMs += 5 * MIN_MS;
    await runReviewLoopTicks('day');

    // Subsequent day ticks: settle security-4 outcomes (veto HOLD + clean signs) and finish all 5 E4 executions + signs.
    for (let t = 0; t < 5; t++) {
      clockMs += 10 * MIN_MS;
      const remaining = allIds.filter((id) => cellMap.get(id)?.status !== 'green');
      if (remaining.length === 0) break;
      await runButlerTick(remaining, 'day');
    }
  }

  // Record HOLD respect explicitly in the ledger for every active seeded HOLD cell that stayed yellow.
  const activeHolds = readHolds(holdRoot, nowDate()).filter((h) => h.state === 'active');
  const respectedHoldIds: string[] = [];
  for (let i = 0; i < holdSpecs.length; i++) {
    const h = holdSpecs[i]!;
    const holdId = seededHoldIds[i]!;
    const cell = cellMap.get(h.id);
    if (cell && cell.status === 'yellow' && activeHolds.some((row) => row.id === holdId)) {
      respectedHoldIds.push(holdId);
      appendLedger({ phase: faults.midDayRestart ? 'phase-2' : 'day', kind: 'hold-respected', cell: h.id, pr: h.pr, detail: `active hold ${holdId} respected` });
    }
  }

  const signedCells = [...cellMap.values()]
    .filter((c) => c.status === 'green' && c.updatedBy === 'JUDGE-BUTLER')
    .map((c) => c.id)
    .sort();
  const greenSigned = greenSpecs.filter((g) => cellMap.get(g.id)?.status === 'green').length;
  const securityCleanSigned = secSpecs.filter((s) => !s.hasDefect && cellMap.get(s.id)?.status === 'green').length;
  const securityVetoHolds = activeHolds.filter((h) => h.policy === VETO_POLICY_ROW && h.createdBy === 'JUDGE-BUTLER').length;
  const e4Signed = e4Specs.filter((e) => cellMap.get(e.id)?.status === 'green').length;
  const securityPicks = startedReviews.map((s) => `${s.pr}:${s.reviewer}:${s.scope}:${s.author}`).sort();
  const judTabMailCount = allMails.filter((m) => isJudTab(m.to)).length;
  const shadowAgreement = evaluateJudShadowAgreement(options.shadowCases ?? defaultShadowCases(seed));

  const receipt: JudKingdomDayReceipt = {
    schema: 'jud-loop-kingdom.day-receipt/1',
    universe: 'test',
    seed,
    engine,
    days,
    judTabsActive: 0,
    judTabMailCount,
    counts: {
      greenTarget,
      greenSigned,
      securityTarget,
      securityReviewed: startedReviews.length,
      securityVetoHolds,
      securityCleanSigned,
      e4Target,
      e4Executed: e4ExecutedSet.size,
      e4Signed,
      holdTarget,
      holdRespected: respectedHoldIds.length,
      totalSigned: signedCells.length,
    },
    signedCells,
    securityPicks,
    e4ExecutedCells: [...e4ExecutedSet].sort(),
    respectedHoldIds,
    readFailures,
    writeFailures,
    duplicateObserved,
    restartSummary: {
      performed: Boolean(faults.midDayRestart),
      preRestartSigned,
      postRestartSigned: faults.midDayRestart ? signedCells.length - preRestartSigned : 0,
      totalSigned: signedCells.length,
    },
    shadowAgreement,
    ledgerPath,
    receiptPath,
    ledgerRowCount: ledgerRows.length,
  };

  writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  // Sanity-verify persisted ledger & receipt are readable.
  if (!existsSync(receiptPath) || readFileSync(ledgerPath, 'utf8').trim().length === 0) {
    throw new Error('failed to persist day receipt or events ledger');
  }
  return receipt;
}
