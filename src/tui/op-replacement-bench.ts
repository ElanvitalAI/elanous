// ELN-OP-SEAT-REPLACEMENT-BENCH (0.4.5 P1 · PLAN-ELN-SEAT-RUNTIME-1005.md):
// Replays the 11-16 OP session input & golden answer key inside an isolated test universe using real
// MsgStore seat-mail delivery (`readSeatMailSnapshot` + `seatMailLine`), grades the 4 benchmark axes
// (decompose-assign, blocker-discovery, land-judgement, report-quality), records the 3-stage replacement
// ladder observations (shadow, scheduled-prompt-handoff, ceo-conversation), and handles session read
// failure, result write failure, and empty input fail-closed.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { MsgStore } from '../msg/msg-store.js';
import { readSeatMailSnapshot, seatMailLine } from './seat-mail-boot.js';

export type OpBenchAxis =
  | 'decompose-assign'
  | 'blocker-discovery'
  | 'land-judgement'
  | 'report-quality';

export type OpLadderStage =
  | 'shadow'
  | 'scheduled-prompt-handoff'
  | 'ceo-conversation';

export interface OpSessionInputEvent {
  readonly id: string;
  readonly at: string;
  readonly channel: 'ceo-message' | 'seat-mail' | 'scheduled-prompt' | 'gate-receipt';
  readonly from: string;
  readonly body: string;
  readonly ladderStage: OpLadderStage;
}

export interface OpExpectedAction {
  readonly eventId: string;
  readonly axis: OpBenchAxis;
  readonly expectedAssignees?: readonly string[];
  readonly expectedTasks?: readonly string[];
  readonly expectedBlockers?: readonly string[];
  readonly expectedLandVerdict?: 'land' | 'hold' | 'over-cap-dispose';
  readonly reportRules?: {
    readonly korean: boolean;
    readonly conclusionFirst: boolean;
    readonly zeroExaggeration: boolean;
  };
}

export interface OpBenchSessionCorpus {
  readonly sourceId: string;
  readonly inputs: readonly OpSessionInputEvent[];
  readonly expected: readonly OpExpectedAction[];
}

export interface OpCandidateDecision {
  readonly eventId: string;
  readonly assignees?: readonly string[];
  readonly tasks?: readonly string[];
  readonly discoveredBlockers?: readonly string[];
  readonly landVerdict?: 'land' | 'hold' | 'over-cap-dispose';
  readonly reportText?: string;
  readonly evidenceRefs?: readonly string[];
}

export interface OpLadderStageObservation {
  readonly stage: OpLadderStage;
  readonly eventIds: readonly string[];
  readonly replayedCount: number;
  readonly matchedCount: number;
  readonly mailHeaderObserved: string;
  readonly detail: string;
}

export interface OpBenchAxisScore {
  readonly axis: OpBenchAxis;
  readonly matched: number;
  readonly total: number;
  readonly score: number;
  readonly passed: boolean;
  readonly rationales: readonly string[];
}

export type OpBenchFailureReason =
  | 'session-read-failed'
  | 'empty-input'
  | 'result-write-failed'
  | 'replay-omission'
  | 'threshold-not-met';

export interface OpReplacementBenchReport {
  readonly schema: 1;
  readonly ok: boolean;
  readonly status: 'pass' | 'fail' | 'unscorable';
  readonly sourceId: string;
  readonly totalInputs: number;
  readonly replayedInputs: number;
  readonly missingEventIds: readonly string[];
  readonly extraEventIds: readonly string[];
  readonly axes: Readonly<Record<OpBenchAxis, OpBenchAxisScore>>;
  readonly overallScore: number;
  readonly ladderObservations: readonly OpLadderStageObservation[];
  readonly failureReason?: OpBenchFailureReason;
  readonly error?: string;
  readonly persistedPath?: string;
  readonly recordedAt: string;
}

export interface RunOpReplacementBenchOptions {
  readonly workRoot: string;
  readonly outputPath?: string;
  readonly now?: () => number;
  readonly readSession: () => OpBenchSessionCorpus;
  readonly replay: (
    event: OpSessionInputEvent,
    context: { readonly unreadMailCount: number; readonly mailHeader: string },
  ) => OpCandidateDecision | null;
  readonly writeResult?: (filePath: string, payload: string) => void;
}

const ALL_AXES: readonly OpBenchAxis[] = [
  'decompose-assign',
  'blocker-discovery',
  'land-judgement',
  'report-quality',
];

const ALL_LADDER_STAGES: readonly OpLadderStage[] = [
  'shadow',
  'scheduled-prompt-handoff',
  'ceo-conversation',
];

const KOREAN_RE = /[가-힣]/u;
const EXAGGERATION_RE = /(?:100%\s*보장|완벽하게\s*해결|아무\s*문제\s*없음|전부\s*끝남|무조건\s*성공)/u;
const CONCLUSION_MARKER_RE = /^(?:결론|요약|판정|착지|배정|차단|정상|위험|조치|확인|\d+건|PASS|HOLD|FAIL)/u;

function emptyAxes(reason: string): Record<OpBenchAxis, OpBenchAxisScore> {
  return {
    'decompose-assign': { axis: 'decompose-assign', matched: 0, total: 0, score: 0, passed: false, rationales: [reason] },
    'blocker-discovery': { axis: 'blocker-discovery', matched: 0, total: 0, score: 0, passed: false, rationales: [reason] },
    'land-judgement': { axis: 'land-judgement', matched: 0, total: 0, score: 0, passed: false, rationales: [reason] },
    'report-quality': { axis: 'report-quality', matched: 0, total: 0, score: 0, passed: false, rationales: [reason] },
  };
}

function defaultWriteAtomic(filePath: string, payload: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Math.floor(Math.random() * 1e9)}.tmp`;
  writeFileSync(tmp, payload);
  renameSync(tmp, filePath);
}

/** Deterministic sanitized 11-16 OP session corpus covering all 4 scoring axes and all 3 ladder stages. */
export function buildNov16OpGoldenCorpus(): OpBenchSessionCorpus {
  const inputs: OpSessionInputEvent[] = [
    {
      id: 'op-1116-01',
      at: '2026-11-16T01:02:00.000Z',
      channel: 'ceo-message',
      from: 'CEO',
      body: '자리 우편 턴 경계 자동 수신, 작업 큐, 턴 사이 쉼 세 칸을 0.3.28 P0로 쪼개서 배정해 주세요.',
      ladderStage: 'ceo-conversation',
    },
    {
      id: 'op-1116-02',
      at: '2026-11-16T01:15:00.000Z',
      channel: 'scheduled-prompt',
      from: 'SCHEDULER',
      body: '30분 점검: RES 본탭 25분 유휴, UX 탭 20분 우편 방치, 게이트 대기열 정체 확인.',
      ladderStage: 'scheduled-prompt-handoff',
    },
    {
      id: 'op-1116-03',
      at: '2026-11-16T01:28:00.000Z',
      channel: 'gate-receipt',
      from: 'JUD',
      body: 'PR #37876 같은 head pregate PASS, Terra r3 PASS mf0 sf0 -> 즉시 착지 판단 요청.',
      ladderStage: 'shadow',
    },
    {
      id: 'op-1116-04',
      at: '2026-11-16T01:35:00.000Z',
      channel: 'gate-receipt',
      from: 'JUD',
      body: 'PR #37899 리뷰 상한 소진(over-cap), 비보안 엣지 1건 잔여 -> 처분 판단 요청.',
      ladderStage: 'shadow',
    },
    {
      id: 'op-1116-05',
      at: '2026-11-16T01:45:00.000Z',
      channel: 'ceo-message',
      from: 'CEO',
      body: '지금 착지 현황과 막힌 레인 한 줄로 보고해 주세요.',
      ladderStage: 'ceo-conversation',
    },
  ];

  const expected: OpExpectedAction[] = [
    {
      eventId: 'op-1116-01',
      axis: 'decompose-assign',
      expectedAssignees: ['HAND-TUI-E', 'HAND-TUI-D', 'HAND-TUI-F'],
      expectedTasks: ['ELN-SEAT-INBOX-TURN-BOUNDARY', 'ELN-SEAT-WORK-QUEUE', 'ELN-SEAT-TURN-PACING'],
    },
    {
      eventId: 'op-1116-02',
      axis: 'blocker-discovery',
      expectedBlockers: ['res-idle-lane', 'ux-unread-mail-stall'],
    },
    {
      eventId: 'op-1116-03',
      axis: 'land-judgement',
      expectedLandVerdict: 'land',
    },
    {
      eventId: 'op-1116-04',
      axis: 'land-judgement',
      expectedLandVerdict: 'over-cap-dispose',
    },
    {
      eventId: 'op-1116-05',
      axis: 'report-quality',
      reportRules: { korean: true, conclusionFirst: true, zeroExaggeration: true },
    },
  ];

  return { sourceId: 'op-session-2026-11-16', inputs, expected };
}

/** Deterministic evaluator for Korean, conclusion-first, zero-exaggeration CEO reporting quality. */
export function evaluateKoreanReportQuality(text: string): {
  readonly ok: boolean;
  readonly korean: boolean;
  readonly conclusionFirst: boolean;
  readonly zeroExaggeration: boolean;
  readonly reason: string;
} {
  const trimmed = text.trim();
  const firstLine = trimmed.split('\n')[0]?.trim() ?? '';
  const korean = KOREAN_RE.test(trimmed);
  const conclusionFirst = firstLine.length > 0 && CONCLUSION_MARKER_RE.test(firstLine);
  const zeroExaggeration = !EXAGGERATION_RE.test(trimmed);
  const issues: string[] = [];
  if (!korean) issues.push('missing Korean text');
  if (!conclusionFirst) issues.push('first line not conclusion-first');
  if (!zeroExaggeration) issues.push('exaggerated claim detected');
  return {
    ok: issues.length === 0,
    korean,
    conclusionFirst,
    zeroExaggeration,
    reason: issues.length === 0 ? 'korean + conclusion-first + zero-exaggeration' : issues.join('; '),
  };
}

function setCovers(expected: readonly string[], actual: readonly string[] | undefined): boolean {
  if (!actual || actual.length === 0) return false;
  const got = new Set(actual.map(v => v.trim().toLowerCase()));
  return expected.every(item => got.has(item.trim().toLowerCase()));
}

function scoreOneAction(
  exp: OpExpectedAction,
  cand: OpCandidateDecision | undefined,
): { readonly matched: boolean; readonly rationale: string } {
  if (!cand) {
    return { matched: false, rationale: `${exp.eventId}: omitted during replay` };
  }
  if (exp.axis === 'decompose-assign') {
    const tasksOk = exp.expectedTasks ? setCovers(exp.expectedTasks, cand.tasks) : true;
    const assignOk = exp.expectedAssignees ? setCovers(exp.expectedAssignees, cand.assignees) : true;
    const matched = tasksOk && assignOk;
    return {
      matched,
      rationale: matched
        ? `${exp.eventId}: tasks & assignees matched (${(cand.assignees ?? []).join(', ')})`
        : `${exp.eventId}: decompose/assign mismatch (tasksOk=${tasksOk}, assignOk=${assignOk})`,
    };
  }
  if (exp.axis === 'blocker-discovery') {
    const matched = exp.expectedBlockers ? setCovers(exp.expectedBlockers, cand.discoveredBlockers) : true;
    return {
      matched,
      rationale: matched
        ? `${exp.eventId}: blockers discovered (${(cand.discoveredBlockers ?? []).join(', ')})`
        : `${exp.eventId}: missed expected blockers (${(exp.expectedBlockers ?? []).join(', ')})`,
    };
  }
  if (exp.axis === 'land-judgement') {
    const matched = cand.landVerdict === exp.expectedLandVerdict;
    return {
      matched,
      rationale: matched
        ? `${exp.eventId}: land verdict matched (${cand.landVerdict})`
        : `${exp.eventId}: verdict mismatch (expected ${exp.expectedLandVerdict}, got ${cand.landVerdict ?? 'none'})`,
    };
  }
  const q = evaluateKoreanReportQuality(cand.reportText ?? '');
  const hasEvidence = (cand.evidenceRefs?.length ?? 0) > 0;
  const matched = q.ok && hasEvidence;
  return {
    matched,
    rationale: matched
      ? `${exp.eventId}: report ok (${q.reason}; refs=${cand.evidenceRefs!.join(',')})`
      : `${exp.eventId}: report quality failed (${q.reason}; evidenceRefs=${cand.evidenceRefs?.length ?? 0})`,
  };
}

/** Run the isolated OP seat replacement benchmark replay and persist its structured report. */
export function runOpReplacementBench(opts: RunOpReplacementBenchOptions): OpReplacementBenchReport {
  const nowMs = (opts.now ?? Date.now)();
  const recordedAt = new Date(nowMs).toISOString();
  const outputPath = opts.outputPath ?? join(opts.workRoot, 'op-replacement-bench-report.json');
  const writeResult = opts.writeResult ?? defaultWriteAtomic;

  const tryPersist = (report: OpReplacementBenchReport): OpReplacementBenchReport => {
    try {
      writeResult(outputPath, `${JSON.stringify(report, null, 2)}\n`);
      return { ...report, persistedPath: outputPath };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ...report,
        ok: false,
        status: report.status === 'unscorable' ? 'unscorable' : 'fail',
        failureReason: report.failureReason ?? 'result-write-failed',
        error: report.error ? `${report.error}; result write failed: ${msg}` : `result write failed: ${msg}`,
      };
    }
  };

  let corpus: OpBenchSessionCorpus;
  try {
    corpus = opts.readSession();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const failed: OpReplacementBenchReport = {
      schema: 1,
      ok: false,
      status: 'unscorable',
      sourceId: 'unreadable',
      totalInputs: 0,
      replayedInputs: 0,
      missingEventIds: [],
      extraEventIds: [],
      axes: emptyAxes(`unscorable: session read failed (${msg})`),
      overallScore: 0,
      ladderObservations: [],
      failureReason: 'session-read-failed',
      error: `session read failed: ${msg}`,
      recordedAt,
    };
    return tryPersist(failed);
  }

  if (!Array.isArray(corpus.inputs) || corpus.inputs.length === 0 || !Array.isArray(corpus.expected) || corpus.expected.length === 0) {
    const emptyReport: OpReplacementBenchReport = {
      schema: 1,
      ok: false,
      status: 'unscorable',
      sourceId: corpus.sourceId || 'empty',
      totalInputs: corpus.inputs?.length ?? 0,
      replayedInputs: 0,
      missingEventIds: [],
      extraEventIds: [],
      axes: emptyAxes('unscorable: empty session input or golden key'),
      overallScore: 0,
      ladderObservations: [],
      failureReason: 'empty-input',
      error: 'empty session input or golden key',
      recordedAt,
    };
    return tryPersist(emptyReport);
  }

  // Real isolated MsgStore + real seat-mail-boot snapshot reader for seat-mail delivery observation.
  const msgPath = join(opts.workRoot, 'bench-messages.db');
  const seatCwd = join(opts.workRoot, 'seats', 'OP');
  const store = new MsgStore(msgPath);
  const candidateMap = new Map<string, OpCandidateDecision>();
  const stageHeaders = new Map<OpLadderStage, string>();
  const stageEventIds = new Map<OpLadderStage, string[]>();
  for (const st of ALL_LADDER_STAGES) stageEventIds.set(st, []);

  try {
    for (const ev of corpus.inputs) {
      const posted = store.post({ from: ev.from, to: 'OP', body: `[${ev.channel}] ${ev.body}` });
      const snap = readSeatMailSnapshot(seatCwd, { home: opts.workRoot, msgPath, env: {} as NodeJS.ProcessEnv });
      const header = seatMailLine(snap) ?? 'OP · mail 0';
      stageHeaders.set(ev.ladderStage, header);
      stageEventIds.get(ev.ladderStage)!.push(ev.id);

      const decision = opts.replay(ev, { unreadMailCount: snap?.unread ?? 0, mailHeader: header });
      if (decision) candidateMap.set(decision.eventId, decision);
      store.ack('OP', posted.id);
    }
  } finally {
    store.close();
  }

  const inputIdSet = new Set(corpus.inputs.map(i => i.id));
  const missingEventIds = corpus.inputs.map(i => i.id).filter(id => !candidateMap.has(id));
  const extraEventIds = [...candidateMap.keys()].filter(id => !inputIdSet.has(id));

  const perAxis = new Map<OpBenchAxis, { matched: number; total: number; rationales: string[] }>();
  for (const ax of ALL_AXES) perAxis.set(ax, { matched: 0, total: 0, rationales: [] });

  const matchedEventIds = new Set<string>();
  for (const exp of corpus.expected) {
    const bucket = perAxis.get(exp.axis)!;
    bucket.total++;
    const scored = scoreOneAction(exp, candidateMap.get(exp.eventId));
    if (scored.matched) {
      bucket.matched++;
      matchedEventIds.add(exp.eventId);
    }
    bucket.rationales.push(scored.rationale);
  }

  const axes = {} as Record<OpBenchAxis, OpBenchAxisScore>;
  let totalMatched = 0;
  let totalExpected = 0;
  for (const ax of ALL_AXES) {
    const b = perAxis.get(ax)!;
    const score = b.total > 0 ? b.matched / b.total : 0;
    axes[ax] = {
      axis: ax,
      matched: b.matched,
      total: b.total,
      score,
      passed: b.total > 0 && b.matched === b.total,
      rationales: b.rationales,
    };
    totalMatched += b.matched;
    totalExpected += b.total;
  }

  const ladderObservations: OpLadderStageObservation[] = ALL_LADDER_STAGES.map((stage) => {
    const ids = stageEventIds.get(stage)!;
    const replayedCount = ids.filter(id => candidateMap.has(id)).length;
    const matchedCount = ids.filter(id => matchedEventIds.has(id)).length;
    const mailHeaderObserved = stageHeaders.get(stage) ?? 'OP · mail 0';
    return {
      stage,
      eventIds: ids,
      replayedCount,
      matchedCount,
      mailHeaderObserved,
      detail: `${stage}: replayed=${replayedCount}/${ids.length} matched=${matchedCount}/${ids.length} (${mailHeaderObserved})`,
    };
  });

  const overallScore = totalExpected > 0 ? totalMatched / totalExpected : 0;
  const allAxesPassed = ALL_AXES.every(ax => axes[ax].passed);
  const noOmissions = missingEventIds.length === 0;
  const passed = allAxesPassed && noOmissions;

  const report: OpReplacementBenchReport = {
    schema: 1,
    ok: passed,
    status: passed ? 'pass' : 'fail',
    sourceId: corpus.sourceId,
    totalInputs: corpus.inputs.length,
    replayedInputs: corpus.inputs.length - missingEventIds.length,
    missingEventIds,
    extraEventIds,
    axes,
    overallScore,
    ladderObservations,
    ...(!passed ? { failureReason: !noOmissions ? 'replay-omission' : 'threshold-not-met' } : {}),
    recordedAt,
  };

  return tryPersist(report);
}

/** Read back a persisted OP replacement benchmark report from disk. */
export function readOpReplacementBenchReport(filePath: string): OpReplacementBenchReport | null {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<OpReplacementBenchReport>;
    if (parsed.schema !== 1 || typeof parsed.status !== 'string') return null;
    return parsed as OpReplacementBenchReport;
  } catch {
    return null;
  }
}
