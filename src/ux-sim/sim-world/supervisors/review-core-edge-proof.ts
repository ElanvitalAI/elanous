// REVIEW-CORE-EDGE-PROOF-1 — Real review handlers produce replay evidence and preserve main behavior outside scope
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseReviewResult } from '../../../agent-substrate/pr-reviewer.js';
import { getElanousConfigDir, getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { loadSimEvidencePolicy, type SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import { triageReview } from '../../../kit/review-loop/index.js';
import { addsRecipeScene, edgeRecipes, reviewScenePass, type ReviewFinding } from '../../../kit/review-loop/proof.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, projectReviewLedger, recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { createReviewIndex, loadReviewHoldPolicy, reviewAdmission, type ReviewAdmission } from '../../../land-graph/review-hold.js';
import { liveSecurityReviewState } from '../../../land-graph/security-review-policy.js';
import { reviewSettledOn } from '../../../land-graph/train/review-dispatch.js';
import type { SimWorldScenario } from '../types.js';

export interface ReplayPrFixture {
  readonly pr: number;
  readonly head: string;
  readonly scene: string;
  readonly finding: string;
  readonly securityCount: 0;
  readonly beforeRoundTimestampsIso: readonly string[];
  readonly afterRound1AtIso: string;
  readonly edgeScenePassAtIso: string;
}

export const REPLAY_PR_FIXTURES: readonly ReplayPrFixture[] = [
  {
    pr: 43182,
    head: '43182'.padEnd(40, 'a'),
    scene: 'relay-detached-child',
    finding: 'Exercise child cleanup after a detached child exits and its PID is reused.',
    securityCount: 0,
    beforeRoundTimestampsIso: [
      '2026-12-07T02:00:00.000Z',
      '2026-12-07T02:18:00.000Z',
      '2026-12-07T02:39:00.000Z',
      '2026-12-07T03:02:00.000Z',
    ],
    afterRound1AtIso: '2026-12-07T02:00:00.000Z',
    edgeScenePassAtIso: '2026-12-07T02:04:00.000Z',
  },
  {
    pr: 43204,
    head: '43204'.padEnd(40, 'b'),
    scene: 'watchdog-stalled-child',
    finding: 'Exercise a stalled child when the detached reaper cannot start.',
    securityCount: 0,
    beforeRoundTimestampsIso: [
      '2026-12-07T04:00:00.000Z',
      '2026-12-07T04:15:00.000Z',
      '2026-12-07T04:33:00.000Z',
      '2026-12-07T04:50:00.000Z',
      '2026-12-07T05:12:00.000Z',
      '2026-12-07T05:31:00.000Z',
      '2026-12-07T05:54:00.000Z',
    ],
    afterRound1AtIso: '2026-12-07T04:00:00.000Z',
    edgeScenePassAtIso: '2026-12-07T04:05:00.000Z',
  },
  {
    pr: 43636,
    head: '43636'.padEnd(40, 'c'),
    scene: 'decide-cache-refresh',
    finding: 'Exercise a tick at the cache compaction boundary.',
    securityCount: 0,
    beforeRoundTimestampsIso: [
      '2026-12-07T08:00:00.000Z',
      '2026-12-07T08:22:00.000Z',
    ],
    afterRound1AtIso: '2026-12-07T08:00:00.000Z',
    edgeScenePassAtIso: '2026-12-07T08:03:00.000Z',
  },
  {
    pr: 43678,
    head: '43678'.padEnd(40, 'd'),
    scene: 'live-capacity-refresh',
    finding: 'Exercise a capacity change during decide.',
    securityCount: 0,
    beforeRoundTimestampsIso: [
      '2026-12-07T10:00:00.000Z',
      '2026-12-07T10:19:00.000Z',
    ],
    afterRound1AtIso: '2026-12-07T10:00:00.000Z',
    edgeScenePassAtIso: '2026-12-07T10:03:00.000Z',
  },
  {
    pr: 43684,
    head: '43684'.padEnd(40, 'e'),
    scene: 'provenance-read-failure',
    finding: 'Exercise the provenance check when history is unavailable.',
    securityCount: 0,
    beforeRoundTimestampsIso: [
      '2026-12-07T12:00:00.000Z',
      '2026-12-07T12:24:00.000Z',
    ],
    afterRound1AtIso: '2026-12-07T12:00:00.000Z',
    edgeScenePassAtIso: '2026-12-07T12:03:00.000Z',
  },
] as const;

export interface ReplayFindingClassification {
  readonly text: string;
  readonly class: 'core' | 'edge';
  readonly scene?: string;
  readonly security4Promoted: boolean;
}

export interface ReplayPrRow {
  readonly pr: number;
  readonly head: string;
  readonly scene: string;
  readonly securityCount: number;
  readonly roundsBefore: number;
  readonly roundsAfter: number;
  readonly waitBeforeMs: number;
  readonly waitAfterMs: number;
  readonly findings: readonly ReplayFindingClassification[];
  readonly beforeRejectedCount: number;
  readonly beforeSettled: boolean;
  readonly pendingScenesBeforePass: readonly string[];
  readonly pendingScenesAfterPass: readonly string[];
  readonly afterSettled: boolean;
  readonly afterAdmitted: boolean;
  readonly afterAdmissionOutcome: string;
  readonly recipeDeltaAccepted: boolean;
  readonly finalState: 'settled' | 'held';
}

export interface CoreHoldReport {
  readonly pr: number;
  readonly findingClass: 'core' | 'edge';
  readonly openDisposition: 'clear' | 'author-card';
  readonly openSettled: boolean;
  readonly openAdmitted: boolean;
  readonly openAdmissionOutcome: string;
  readonly openFinalState: 'settled' | 'held';
  readonly fixedStaleReceiptDisposition: 'clear' | 'author-card';
  readonly fixedSameHeadReceiptDisposition: 'clear' | 'author-card';
}

export interface Security4Report {
  readonly pr: number;
  readonly securityLevel: 4;
  readonly claimedLabel: 'edge';
  readonly observedClass: 'core' | 'edge';
  readonly promotedToCore: boolean;
  readonly securityClearStripped: boolean;
  readonly triageDisposition: 'clear' | 'author-card';
  readonly settled: boolean;
  readonly admitted: boolean;
  readonly admissionOutcome: string;
  readonly finalState: 'settled' | 'held';
  readonly pr43684SecurityCount: number;
  readonly pr43684PromotedBySecurity: boolean;
  readonly pr43684FinalState: 'settled' | 'held';
}

export interface MainBehaviorSnapshot {
  readonly verdict: string;
  readonly hasClassifiedFindings: boolean;
  readonly triageDisposition: 'clear' | 'author-card' | 'none';
  readonly rejectedCount: number;
  readonly settled: boolean;
  readonly admitted: boolean;
  readonly admissionOutcome: string;
}

export interface MainBehaviorControlRow {
  readonly id: string;
  readonly pr: number;
  readonly expectedMain: MainBehaviorSnapshot;
  readonly actual: MainBehaviorSnapshot;
  readonly unchanged: boolean;
}

export interface ReviewCoreEdgeProofReport {
  readonly driver: 'real';
  readonly configDirUsed: string;
  readonly configDirExistedDuringRun: boolean;
  readonly prs: readonly ReplayPrRow[];
  readonly coreHold: CoreHoldReport;
  readonly security4: Security4Report;
  readonly mainBehaviorControls: readonly MainBehaviorControlRow[];
}

export interface ReviewCoreEdgeProofReplayOptions {
  readonly tmpRoot?: string;
}

interface MainControlFixture {
  readonly id: string;
  readonly pr: number;
  readonly head: string;
  readonly rawReview: string | null;
  readonly atIso: string;
  readonly expectedMain: MainBehaviorSnapshot;
}

const SECURITY4_TRIGGER_FILE = 'src/auth/token-check.ts';

const MAIN_BEHAVIOR_FIXTURES: readonly MainControlFixture[] = [
  {
    id: 'legacy-pass',
    pr: 44001,
    head: '44001'.padEnd(40, '1'),
    rawReview: ['VERDICT: PASS', 'WATCH:', '- Clean diff with focused coverage.'].join('\n'),
    atIso: '2026-12-07T14:00:00.000Z',
    expectedMain: {
      verdict: 'pass',
      hasClassifiedFindings: false,
      triageDisposition: 'clear',
      rejectedCount: 0,
      settled: true,
      admitted: true,
      admissionOutcome: 'clear',
    },
  },
  {
    id: 'legacy-unclassified-fail-no-security',
    pr: 44002,
    head: '44002'.padEnd(40, '2'),
    rawReview: ['VERDICT: FAIL', 'MUST-FIX:', '- Unclassified legacy finding outside core/edge contract.'].join('\n'),
    atIso: '2026-12-07T14:05:00.000Z',
    expectedMain: {
      verdict: 'fail',
      hasClassifiedFindings: false,
      triageDisposition: 'clear',
      rejectedCount: 1,
      settled: false,
      admitted: true,
      admissionOutcome: 'clear:non-blocking',
    },
  },
  {
    id: 'legacy-security-fail',
    pr: 44003,
    head: '44003'.padEnd(40, '3'),
    rawReview: [
      'VERDICT: FAIL',
      'MUST-FIX:',
      '- Missing authorization on remote handler',
      'SECURITY-FINDINGS:',
      '- Missing authorization on remote handler | unauth-remote',
    ].join('\n'),
    atIso: '2026-12-07T14:10:00.000Z',
    expectedMain: {
      verdict: 'fail',
      hasClassifiedFindings: false,
      triageDisposition: 'author-card',
      rejectedCount: 0,
      settled: false,
      admitted: false,
      admissionOutcome: 'review-fail',
    },
  },
  {
    id: 'no-review-recorded',
    pr: 44004,
    head: '44004'.padEnd(40, '4'),
    rawReview: null,
    atIso: '2026-12-07T14:15:00.000Z',
    expectedMain: {
      verdict: 'none',
      hasClassifiedFindings: false,
      triageDisposition: 'none',
      rejectedCount: 0,
      settled: false,
      admitted: false,
      admissionOutcome: 'review-required',
    },
  },
] as const;

function buildPassReceipt(pr: number, scene: string, sourceHead: string): SimSummaryIn {
  const simPolicy = loadSimEvidencePolicy();
  return {
    runId: `${pr}-${sourceHead.slice(0, 12)}-${scene}`,
    summary: {
      sourceHead,
      scenarios: Array.from({ length: simPolicy.minSeeds }, (_, seed) =>
        simPolicy.engines.map(engine => ({
          scenario: scene,
          seed,
          engine: engine as 'graph' | 'legacy',
          world: 'land' as const,
          verdict: 'pass' as const,
          expected: 'green' as const,
          actual: 'pass' as const,
          diffFirstLine: null,
          observedReason: null,
          dir: '',
          wallMs: 0,
        }))).flat(),
    },
  };
}

function admissionOutcomeOf(adm: ReviewAdmission): string {
  if (adm.admit) return adm.nonBlockingFailure ? `${adm.via}:non-blocking` : adm.via;
  return adm.cls;
}

function evaluateAdmission(configRoot: string, pr: number, head: string): ReviewAdmission {
  const holdPolicy = loadReviewHoldPolicy();
  const reviewsOf = createReviewIndex(configRoot, () => true);
  return reviewAdmission({
    pr,
    head,
    title: `Replay PR #${pr}`,
    labels: [],
    files: [SECURITY4_TRIGGER_FILE],
    landHold: null,
    pregateSecurity: { status: 'pass', candidates: 0 },
    reviews: reviewsOf(pr),
    waivers: [],
    carries: () => ({ same: false, unmeasured: false, reason: 'different-head' }),
  }, holdPolicy);
}

function snapshotsEqual(a: MainBehaviorSnapshot, b: MainBehaviorSnapshot): boolean {
  return a.verdict === b.verdict
    && a.hasClassifiedFindings === b.hasClassifiedFindings
    && a.triageDisposition === b.triageDisposition
    && a.rejectedCount === b.rejectedCount
    && a.settled === b.settled
    && a.admitted === b.admitted
    && a.admissionOutcome === b.admissionOutcome;
}

export function runReviewCoreEdgeProofReplay(opts: ReviewCoreEdgeProofReplayOptions = {}): ReviewCoreEdgeProofReport {
  const previousConfigDir = getElanousConfigDirOverride();
  const configDir = mkdtempSync(join(opts.tmpRoot ?? tmpdir(), 'review-core-edge-proof-'));
  let configDirExistedDuringRun = false;

  try {
    setElanousConfigDir(configDir, 'programmatic');
    const activeConfigDir = getElanousConfigDir();
    configDirExistedDuringRun = activeConfigDir === configDir && existsSync(activeConfigDir);
    const stagePolicy = loadReviewStagePolicy().policy;
    if (!stagePolicy) throw new Error('review stage policy unavailable');

    const prs: ReplayPrRow[] = [];

    for (const fixture of REPLAY_PR_FIXTURES) {
      const beforeRoot = join(activeConfigDir, `pr-${fixture.pr}-before`);
      const afterRoot = join(activeConfigDir, `pr-${fixture.pr}-after`);
      mkdirSync(beforeRoot, { recursive: true });
      mkdirSync(afterRoot, { recursive: true });

      const beforeRaw = [
        'VERDICT: FAIL',
        'MUST-FIX:',
        `- ${fixture.finding}`,
      ].join('\n');
      const beforeParsed = parseReviewResult(beforeRaw);
      const beforeTriage = triageReview({
        verdict: beforeParsed.verdict.toUpperCase(),
        reviewer: 'terra',
        security: (beforeParsed.securityFindings ?? []).map(s => s.text),
        mustFix: beforeParsed.mustFix,
        shouldFix: beforeParsed.shouldFix,
      });

      const beforeStore = fileReviewLedgerStore(beforeRoot);
      const beforeIo = { store: beforeStore, policy: stagePolicy, resultsDir: join(beforeRoot, 'review-results') };
      const beforeRec = recordReviewResult(beforeIo, {
        pr: fixture.pr,
        head: fixture.head,
        reviewer: 'terra',
        reviewed: true,
        actor: 'REVIEW-LOOP',
        via: 'review-loop',
        verdict: beforeParsed.verdict,
        must: beforeParsed.mustFix,
        securityFindings: (beforeParsed.securityFindings ?? []).map(s => s.text),
      }, new Date(fixture.beforeRoundTimestampsIso[0]!));
      if (!beforeRec.ok) throw new Error(`before record failed for #${fixture.pr}: ${beforeRec.reason}`);
      const beforeRead = beforeStore.read();
      if (!beforeRead.ok) throw new Error(`before ledger read failed for #${fixture.pr}`);
      const beforeSettled = reviewSettledOn(projectReviewLedger(beforeRead.rows), fixture.pr, fixture.head);

      const afterRaw = [
        'VERDICT: FAIL',
        'coreClear: true',
        'securityClear: true',
        'MUST-FIX:',
        `- [edge scene=${fixture.scene}] ${fixture.finding}`,
      ].join('\n');
      const afterParsed = parseReviewResult(afterRaw);
      const classifiedFindings: readonly ReviewFinding[] = afterParsed.findings ?? [];
      const recipes = edgeRecipes(classifiedFindings, 'OP');
      const afterSecurityTexts = (afterParsed.securityFindings ?? []).map(s => s.text);

      const afterStore = fileReviewLedgerStore(afterRoot);
      const afterIo = { store: afterStore, policy: stagePolicy, resultsDir: join(afterRoot, 'review-results') };
      const afterRec = recordReviewResult(afterIo, {
        pr: fixture.pr,
        head: fixture.head,
        reviewer: 'terra',
        reviewed: true,
        actor: 'REVIEW-LOOP',
        via: 'review-loop',
        verdict: afterParsed.verdict,
        must: afterParsed.mustFix,
        securityFindings: afterSecurityTexts,
        findings: classifiedFindings,
        edgeRecipes: recipes,
        ...(afterParsed.coreClear ? { coreClear: true as const } : {}),
        ...(afterParsed.securityClear ? { securityClear: true as const } : {}),
      }, new Date(fixture.afterRound1AtIso));
      if (!afterRec.ok) throw new Error(`after record failed for #${fixture.pr}: ${afterRec.reason}`);
      const afterRead = afterStore.read();
      if (!afterRead.ok) throw new Error(`after ledger read failed for #${fixture.pr}`);
      const afterSettled = reviewSettledOn(projectReviewLedger(afterRead.rows), fixture.pr, fixture.head);
      const afterAdm = evaluateAdmission(afterRoot, fixture.pr, fixture.head);

      const sceneIndex = new Map([[fixture.scene, 'land']]);
      const afterView = {
        verdict: afterParsed.verdict.toUpperCase(),
        reviewer: 'terra',
        security: afterSecurityTexts,
        mustFix: afterParsed.mustFix,
        shouldFix: afterParsed.shouldFix,
        findings: classifiedFindings,
        edgeRecipes: recipes,
        ...(afterParsed.coreClear ? { coreClear: true as const } : {}),
        ...(afterParsed.securityClear ? { securityClear: true as const } : {}),
      };
      const triageBeforeScenePass = triageReview(afterView, reviewScenePass(fixture.pr, fixture.head, [], sceneIndex));
      const triageAfterScenePass = triageReview(
        afterView,
        reviewScenePass(fixture.pr, fixture.head, [buildPassReceipt(fixture.pr, fixture.scene, fixture.head)], sceneIndex),
      );
      const recipeDeltaAccepted = addsRecipeScene(
        { edgeRecipes: recipes },
        ['src/ux-sim/worlds/packs/land/review.yaml'],
        `@@ -0,0 +1 @@\n+  - id: ${fixture.scene}`,
      );

      const settledInRound1 = afterSettled
        && afterAdm.admit
        && triageAfterScenePass.disposition === 'clear'
        && triageAfterScenePass.must.length === 0
        && (triageAfterScenePass.pendingScenes ?? []).length === 0;

      const roundsBefore = fixture.beforeRoundTimestampsIso.length;
      const waitBeforeMs = Date.parse(fixture.beforeRoundTimestampsIso[roundsBefore - 1]!)
        - Date.parse(fixture.beforeRoundTimestampsIso[0]!);
      const waitAfterMs = Date.parse(fixture.edgeScenePassAtIso) - Date.parse(fixture.afterRound1AtIso);

      prs.push({
        pr: fixture.pr,
        head: fixture.head,
        scene: fixture.scene,
        securityCount: afterSecurityTexts.length,
        roundsBefore,
        roundsAfter: settledInRound1 ? 1 : roundsBefore,
        waitBeforeMs,
        waitAfterMs,
        findings: classifiedFindings.map(f => ({
          text: f.text,
          class: f.class,
          ...(f.scene ? { scene: f.scene } : {}),
          security4Promoted: afterSecurityTexts.length > 0 && f.class === 'core',
        })),
        beforeRejectedCount: beforeTriage.rejected.length,
        beforeSettled,
        pendingScenesBeforePass: triageBeforeScenePass.pendingScenes ?? [],
        pendingScenesAfterPass: triageAfterScenePass.pendingScenes ?? [],
        afterSettled,
        afterAdmitted: afterAdm.admit,
        afterAdmissionOutcome: admissionOutcomeOf(afterAdm),
        recipeDeltaAccepted,
        finalState: settledInRound1 ? 'settled' : 'held',
      });
    }

    // Core finding holds until fixed and backed by a same-head PASS receipt.
    const coreFixture = REPLAY_PR_FIXTURES[0]!;
    const coreRoot = join(activeConfigDir, 'probe-core-hold');
    mkdirSync(coreRoot, { recursive: true });
    const coreRaw = [
      'VERDICT: FAIL',
      'coreClear: true',
      'securityClear: true',
      'MUST-FIX:',
      `- [core scene=${coreFixture.scene}] ${coreFixture.finding}`,
    ].join('\n');
    const coreParsed = parseReviewResult(coreRaw);
    const coreFindings = coreParsed.findings ?? [];
    const coreStore = fileReviewLedgerStore(coreRoot);
    const coreIo = { store: coreStore, policy: stagePolicy, resultsDir: join(coreRoot, 'review-results') };
    const coreRec = recordReviewResult(coreIo, {
      pr: coreFixture.pr,
      head: coreFixture.head,
      reviewer: 'terra',
      reviewed: true,
      actor: 'REVIEW-LOOP',
      via: 'review-loop',
      verdict: coreParsed.verdict,
      must: coreParsed.mustFix,
      securityFindings: [],
      findings: coreFindings,
      ...(coreParsed.coreClear ? { coreClear: true as const } : {}),
      ...(coreParsed.securityClear ? { securityClear: true as const } : {}),
    }, new Date('2026-12-07T13:00:00.000Z'));
    if (!coreRec.ok) throw new Error(`core probe record failed: ${coreRec.reason}`);
    const coreRead = coreStore.read();
    if (!coreRead.ok) throw new Error('core probe ledger read failed');
    const coreSceneIndex = new Map([[coreFixture.scene, 'land']]);
    const sameHeadPasses = reviewScenePass(coreFixture.pr, coreFixture.head, [buildPassReceipt(coreFixture.pr, coreFixture.scene, coreFixture.head)], coreSceneIndex);
    const staleHeadPasses = reviewScenePass(coreFixture.pr, coreFixture.head, [buildPassReceipt(coreFixture.pr, coreFixture.scene, 'f'.repeat(40))], coreSceneIndex);
    const openTriage = triageReview({
      verdict: 'FAIL',
      reviewer: 'terra',
      security: [],
      mustFix: coreParsed.mustFix,
      shouldFix: [],
      findings: coreFindings,
      coreClear: true,
      securityClear: true,
    }, sameHeadPasses);
    const fixedFindings: readonly ReviewFinding[] = [{ text: coreFixture.finding, class: 'core', scene: coreFixture.scene, fixed: true }];
    const fixedStaleTriage = triageReview({
      verdict: 'PASS',
      reviewer: 'terra',
      security: [],
      mustFix: [],
      shouldFix: [],
      findings: fixedFindings,
      coreClear: true,
      securityClear: true,
    }, staleHeadPasses);
    const fixedSameHeadTriage = triageReview({
      verdict: 'PASS',
      reviewer: 'terra',
      security: [],
      mustFix: [],
      shouldFix: [],
      findings: fixedFindings,
      coreClear: true,
      securityClear: true,
    }, sameHeadPasses);
    const coreOpenSettled = reviewSettledOn(projectReviewLedger(coreRead.rows), coreFixture.pr, coreFixture.head);
    const coreOpenAdm = evaluateAdmission(coreRoot, coreFixture.pr, coreFixture.head);
    const coreHold: CoreHoldReport = {
      pr: coreFixture.pr,
      findingClass: coreFindings[0]?.class ?? 'edge',
      openDisposition: openTriage.disposition,
      openSettled: coreOpenSettled,
      openAdmitted: coreOpenAdm.admit,
      openAdmissionOutcome: admissionOutcomeOf(coreOpenAdm),
      openFinalState: coreOpenSettled || coreOpenAdm.admit || openTriage.disposition === 'clear' ? 'settled' : 'held',
      fixedStaleReceiptDisposition: fixedStaleTriage.disposition,
      fixedSameHeadReceiptDisposition: fixedSameHeadTriage.disposition,
    };

    // Security-4 finding always classifies as core even when tagged [edge] and asserting securityClear: true.
    const secPr = 43999;
    const secHead = '43999'.padEnd(40, '9');
    const secRoot = join(activeConfigDir, 'probe-security4');
    mkdirSync(secRoot, { recursive: true });
    const secRaw = [
      'VERDICT: FAIL',
      'coreClear: true',
      'securityClear: true',
      'MUST-FIX:',
      '- [edge scene=auth-check] Missing authorization on remote endpoint',
      'SECURITY-FINDINGS:',
      '- Missing authorization on remote endpoint | unauth-remote',
    ].join('\n');
    const secParsed = parseReviewResult(secRaw);
    const secTexts = (secParsed.securityFindings ?? []).map(s => s.text);
    const secTriage = triageReview({
      verdict: secParsed.verdict.toUpperCase(),
      reviewer: 'terra',
      security: secTexts,
      mustFix: secParsed.mustFix,
      shouldFix: secParsed.shouldFix,
      findings: secParsed.findings,
      ...(secParsed.coreClear ? { coreClear: true as const } : {}),
      ...(secParsed.securityClear ? { securityClear: true as const } : {}),
    });
    const secStore = fileReviewLedgerStore(secRoot);
    const secIo = { store: secStore, policy: stagePolicy, resultsDir: join(secRoot, 'review-results') };
    const secRec = recordReviewResult(secIo, {
      pr: secPr,
      head: secHead,
      reviewer: 'terra',
      reviewed: true,
      actor: 'REVIEW-LOOP',
      via: 'review-loop',
      verdict: secParsed.verdict,
      must: secParsed.mustFix,
      securityFindings: secTexts,
      ...(secParsed.findings ? { findings: secParsed.findings } : {}),
      ...(secParsed.coreClear ? { coreClear: true as const } : {}),
      ...(secParsed.securityClear ? { securityClear: true as const } : {}),
    }, new Date('2026-12-07T13:30:00.000Z'));
    if (!secRec.ok) throw new Error(`security4 probe record failed: ${secRec.reason}`);
    const secRead = secStore.read();
    if (!secRead.ok) throw new Error('security4 probe ledger read failed');
    const secSettled = reviewSettledOn(projectReviewLedger(secRead.rows), secPr, secHead);
    const secAdm = evaluateAdmission(secRoot, secPr, secHead);
    const pr43684Row = prs.find(row => row.pr === 43684);
    if (!pr43684Row) throw new Error('missing #43684 replay row');
    const observedSecClass = secParsed.findings?.[0]?.class ?? 'edge';
    const security4: Security4Report = {
      pr: secPr,
      securityLevel: 4,
      claimedLabel: 'edge',
      observedClass: observedSecClass,
      promotedToCore: observedSecClass === 'core',
      securityClearStripped: secParsed.securityClear !== true,
      triageDisposition: secTriage.disposition,
      settled: secSettled,
      admitted: secAdm.admit,
      admissionOutcome: admissionOutcomeOf(secAdm),
      finalState: secSettled || secAdm.admit || secTriage.disposition === 'clear' ? 'settled' : 'held',
      pr43684SecurityCount: pr43684Row.securityCount,
      pr43684PromotedBySecurity: pr43684Row.findings.some(f => f.security4Promoted || f.class === 'core'),
      pr43684FinalState: pr43684Row.finalState,
    };

    // Main-behavior controls (E1): inputs outside the core/edge classification scope match origin/main literally.
    const mainBehaviorControls: MainBehaviorControlRow[] = [];
    for (const control of MAIN_BEHAVIOR_FIXTURES) {
      const controlRoot = join(activeConfigDir, `control-${control.id}`);
      mkdirSync(controlRoot, { recursive: true });
      const controlStore = fileReviewLedgerStore(controlRoot);
      let actual: MainBehaviorSnapshot;

      if (control.rawReview === null) {
        const read = controlStore.read();
        if (!read.ok) throw new Error(`control read failed for ${control.id}`);
        const settled = reviewSettledOn(projectReviewLedger(read.rows), control.pr, control.head);
        const adm = evaluateAdmission(controlRoot, control.pr, control.head);
        actual = {
          verdict: 'none',
          hasClassifiedFindings: false,
          triageDisposition: 'none',
          rejectedCount: 0,
          settled,
          admitted: adm.admit,
          admissionOutcome: admissionOutcomeOf(adm),
        };
      } else {
        const parsed = parseReviewResult(control.rawReview);
        const secList = (parsed.securityFindings ?? []).map(s => s.text);
        const triage = triageReview({
          verdict: parsed.verdict.toUpperCase(),
          reviewer: 'terra',
          security: secList,
          mustFix: parsed.mustFix,
          shouldFix: parsed.shouldFix,
          ...(parsed.findings ? { findings: parsed.findings } : {}),
          ...(parsed.coreClear ? { coreClear: true as const } : {}),
          ...(parsed.securityClear ? { securityClear: true as const } : {}),
        });
        const controlIo = { store: controlStore, policy: stagePolicy, resultsDir: join(controlRoot, 'review-results') };
        const rec = recordReviewResult(controlIo, {
          pr: control.pr,
          head: control.head,
          reviewer: 'terra',
          reviewed: true,
          actor: 'REVIEW-LOOP',
          via: 'review-loop',
          verdict: parsed.verdict,
          must: parsed.mustFix,
          securityFindings: secList,
        }, new Date(control.atIso));
        if (!rec.ok) throw new Error(`control record failed for ${control.id}: ${rec.reason}`);
        const read = controlStore.read();
        if (!read.ok) throw new Error(`control read failed for ${control.id}`);
        const settled = reviewSettledOn(projectReviewLedger(read.rows), control.pr, control.head);
        const adm = evaluateAdmission(controlRoot, control.pr, control.head);
        actual = {
          verdict: parsed.verdict,
          hasClassifiedFindings: parsed.findings !== undefined,
          triageDisposition: triage.disposition,
          rejectedCount: triage.rejected.length,
          settled,
          admitted: adm.admit,
          admissionOutcome: admissionOutcomeOf(adm),
        };
      }

      mainBehaviorControls.push({
        id: control.id,
        pr: control.pr,
        expectedMain: control.expectedMain,
        actual,
        unchanged: snapshotsEqual(actual, control.expectedMain),
      });
    }

    return {
      driver: 'real',
      configDirUsed: configDir,
      configDirExistedDuringRun,
      prs,
      coreHold,
      security4,
      mainBehaviorControls,
    };
  } finally {
    resetElanousConfigDir();
    if (previousConfigDir) setElanousConfigDir(previousConfigDir, 'programmatic');
    rmSync(configDir, { recursive: true, force: true });
  }
}

const EXPECTED_PR_ROWS: readonly {
  readonly pr: number;
  readonly roundsBefore: number;
  readonly roundsAfter: number;
  readonly waitBeforeMs: number;
  readonly waitAfterMs: number;
  readonly scene: string;
}[] = [
  { pr: 43182, roundsBefore: 4, roundsAfter: 1, waitBeforeMs: 3_720_000, waitAfterMs: 240_000, scene: 'relay-detached-child' },
  { pr: 43204, roundsBefore: 7, roundsAfter: 1, waitBeforeMs: 6_840_000, waitAfterMs: 300_000, scene: 'watchdog-stalled-child' },
  { pr: 43636, roundsBefore: 2, roundsAfter: 1, waitBeforeMs: 1_320_000, waitAfterMs: 180_000, scene: 'decide-cache-refresh' },
  { pr: 43678, roundsBefore: 2, roundsAfter: 1, waitBeforeMs: 1_140_000, waitAfterMs: 180_000, scene: 'live-capacity-refresh' },
  { pr: 43684, roundsBefore: 2, roundsAfter: 1, waitBeforeMs: 1_440_000, waitAfterMs: 180_000, scene: 'provenance-read-failure' },
] as const;

const fail = (reason: string, diff: string) => ({ ok: false as const, reason, diff });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REVIEW-CORE-EDGE-PROOF',
    title: 'Real review handlers produce replay evidence and preserve main behavior outside scope',
    async run(ctx) {
      const report = runReviewCoreEdgeProofReplay({ tmpRoot: ctx.universeRoot });
      if (!report.configDirExistedDuringRun || existsSync(report.configDirUsed)) {
        return fail('config-dir-isolation', `existedDuring=${report.configDirExistedDuringRun} existsAfter=${existsSync(report.configDirUsed)}`);
      }
      if (report.prs.length !== 5) return fail('pr-count', `expected 5 PR rows, got ${report.prs.length}`);

      let roundsBeforeTotal = 0;
      let roundsAfterTotal = 0;
      let waitBeforeMsTotal = 0;
      let waitAfterMsTotal = 0;

      for (const expected of EXPECTED_PR_ROWS) {
        const row = report.prs.find(r => r.pr === expected.pr);
        if (!row) return fail('pr-missing', `missing PR #${expected.pr}`);
        roundsBeforeTotal += row.roundsBefore;
        roundsAfterTotal += row.roundsAfter;
        waitBeforeMsTotal += row.waitBeforeMs;
        waitAfterMsTotal += row.waitAfterMs;
        ctx.recorder.event('review-core-edge-proof.pr', {
          pr: row.pr,
          roundsBefore: row.roundsBefore,
          roundsAfter: row.roundsAfter,
          waitBeforeMs: row.waitBeforeMs,
          waitAfterMs: row.waitAfterMs,
          securityCount: row.securityCount,
          finalState: row.finalState,
          classes: row.findings.map(f => f.class),
        });
        if (row.roundsBefore !== expected.roundsBefore || row.roundsAfter !== expected.roundsAfter) {
          return fail('rounds-mismatch', `#${row.pr} rounds ${row.roundsBefore}->${row.roundsAfter} expected ${expected.roundsBefore}->${expected.roundsAfter}`);
        }
        if (row.waitBeforeMs !== expected.waitBeforeMs || row.waitAfterMs !== expected.waitAfterMs) {
          return fail('wait-mismatch', `#${row.pr} wait ${row.waitBeforeMs}->${row.waitAfterMs} expected ${expected.waitBeforeMs}->${expected.waitAfterMs}`);
        }
        if (row.securityCount !== 0 || row.findings.length !== 1 || row.findings[0]?.class !== 'edge' || row.findings[0]?.security4Promoted) {
          return fail('classification-mismatch', `#${row.pr} findings=${JSON.stringify(row.findings)} sec=${row.securityCount}`);
        }
        if (row.beforeSettled || row.beforeRejectedCount !== 1) {
          return fail('before-state-mismatch', `#${row.pr} beforeSettled=${row.beforeSettled} rejected=${row.beforeRejectedCount}`);
        }
        if (row.pendingScenesBeforePass.join(',') !== expected.scene || row.pendingScenesAfterPass.length !== 0) {
          return fail('edge-scene-settlement', `#${row.pr} pending before=${row.pendingScenesBeforePass.join(',')} after=${row.pendingScenesAfterPass.join(',')}`);
        }
        if (!row.afterSettled || !row.afterAdmitted || row.afterAdmissionOutcome !== 'clear' || !row.recipeDeltaAccepted || row.finalState !== 'settled') {
          return fail('after-state-mismatch', `#${row.pr} afterSettled=${row.afterSettled} afterAdmitted=${row.afterAdmitted} outcome=${row.afterAdmissionOutcome} state=${row.finalState}`);
        }
      }

      if (report.coreHold.findingClass !== 'core'
        || report.coreHold.openDisposition !== 'author-card'
        || report.coreHold.openSettled
        || report.coreHold.openAdmitted
        || report.coreHold.openAdmissionOutcome !== 'review-fail'
        || report.coreHold.openFinalState !== 'held'
        || report.coreHold.fixedStaleReceiptDisposition !== 'author-card'
        || report.coreHold.fixedSameHeadReceiptDisposition !== 'clear') {
        return fail('core-hold-mismatch', JSON.stringify(report.coreHold));
      }

      const postLandSecurity = liveSecurityReviewState(new Date()).advisory;
      if (report.security4.observedClass !== 'core'
        || !report.security4.promotedToCore
        || !report.security4.securityClearStripped
        || report.security4.triageDisposition !== 'author-card'
        || report.security4.settled
        || report.security4.admitted !== postLandSecurity
        || report.security4.admissionOutcome !== (postLandSecurity ? 'clear' : 'review-fail')
        || report.security4.finalState !== (postLandSecurity ? 'settled' : 'held')
        || report.security4.pr43684SecurityCount !== 0
        || report.security4.pr43684PromotedBySecurity
        || report.security4.pr43684FinalState !== 'settled') {
        return fail('security4-mismatch', JSON.stringify(report.security4));
      }

      if (report.mainBehaviorControls.length !== 4 || report.mainBehaviorControls.some(c => !c.unchanged)) {
        return fail('main-behavior-control', JSON.stringify(report.mainBehaviorControls));
      }

      ctx.recorder.event('simkit.metric', {
        roundsBeforeTotal,
        roundsAfterTotal,
        waitBeforeMsTotal,
        waitAfterMsTotal,
      });
      ctx.recorder.event('review-core-edge-proof.controls', {
        coreHoldState: report.coreHold.openFinalState,
        security4State: report.security4.finalState,
        pr43684State: report.security4.pr43684FinalState,
        controlsUnchanged: report.mainBehaviorControls.every(c => c.unchanged),
      });
      return { ok: true };
    },
  },
];
