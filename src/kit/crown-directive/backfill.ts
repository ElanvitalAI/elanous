/**
 * MEMORY-BACKFILL-CROWN (0.4.6 · P0):
 * Retroactively recovers missed CEO directives during seat memory recording gaps from
 * all four canonical sources (context-bus decision/handoff/commitment, CEO raw bus,
 * crown-directive mail, and Claude OP memory notes), deduplicates against existing cards,
 * marks superseded directives («대체됨»), pins only currently active directives, verifies
 * 5/5 isolated test-universe recall, and writes the MEMORY-BACKFILL.md ledger.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  CROWN_CARD_PREFIX,
  directiveCardOf,
  directiveMemoryBody,
  directiveMemoryDescription,
  isActive,
  loadCrownDirectivePolicy,
  readDirectiveCards,
  recordDirectiveCard,
  type CrownDirectivePolicy,
  type DirectiveCard,
  type DirectiveShape,
} from './index.js';
import {
  listSeatMemories,
  markSeatMemorySuperseded,
  pinSeatMemory,
  promoteSeatMemoryToCommon,
  recallSeatMemoriesForTurn,
  saveSeatMemory,
  searchSeatAndCommonMemories,
  seatMemoryDir,
  seatMemoryUpdatedAtMs,
  type SeatMemoryEntry,
} from '../../seat-memory/seat-memory.js';

const CROWN = '\u{1F451}';

export type BackfillSourceKind =
  | 'context-bus'
  | 'crown-bus'
  | 'crown-directive-mail'
  | 'claude-op-memory';

export interface SeatMemoryGapRow {
  readonly seat: string;
  readonly cardCount: number;
  readonly lastRecordedAt: string | null;
  readonly lastCardName: string | null;
  readonly gapDurationMs: number | null;
}

export interface BackfillRawSourceItem {
  readonly sourceKind: BackfillSourceKind;
  readonly sourceRef: string;
  readonly slug: string;
  readonly quote: string;
  readonly scope: string;
  readonly recordedAt: string;
  readonly targetSeats: readonly string[];
  /** Optional explicit expiration ISO; defaults to policy defaultExpiryH from recordedAt. */
  readonly expiresAt?: string;
  /** True when the directive is still currently valid and should be pinned (unless superseded/expired). */
  readonly pinCandidate?: boolean;
  /** Existing card names or candidate slugs that this newer directive supersedes. */
  readonly supersedes?: readonly string[];
  /** Optional structural binding shape for directive card ledger. */
  readonly shape?: DirectiveShape | null;
  /** Optional recall query hint for automated verification; defaults to derived keywords from quote + scope. */
  readonly recallQuery?: string;
}

export interface BackfillSourcesInput {
  readonly contextBus?: readonly Omit<BackfillRawSourceItem, 'sourceKind'>[];
  readonly crownBus?: readonly Omit<BackfillRawSourceItem, 'sourceKind'>[];
  readonly crownDirectiveMail?: readonly Omit<BackfillRawSourceItem, 'sourceKind'>[];
  readonly claudeOpMemory?: readonly Omit<BackfillRawSourceItem, 'sourceKind'>[];
}

export interface NormalizedBackfillCandidate extends BackfillRawSourceItem {
  readonly cardName: string;
  readonly quoteFingerprint: string;
  readonly activeAtNow: boolean;
}

export type CandidateDisposition = 'record-pin' | 'record-unpinned' | 'duplicate' | 'superseded' | 'expired';

export interface PlannedBackfillCandidate {
  readonly candidate: NormalizedBackfillCandidate;
  readonly disposition: CandidateDisposition;
  readonly reason: string;
  readonly supersededBy?: string;
}

export interface SupersededExistingAction {
  readonly existingName: string;
  readonly supersededByName: string;
  readonly reason: string;
}

export interface BackfillPlan {
  readonly candidates: readonly PlannedBackfillCandidate[];
  readonly toWrite: readonly PlannedBackfillCandidate[];
  readonly duplicates: readonly PlannedBackfillCandidate[];
  readonly supersededCandidates: readonly PlannedBackfillCandidate[];
  readonly expiredCandidates: readonly PlannedBackfillCandidate[];
  readonly supersedeExisting: readonly SupersededExistingAction[];
}

export interface BackfillRecallRow {
  readonly cardName: string;
  readonly query: string;
  readonly searchHit: boolean;
  readonly turnRecallHit: boolean;
  readonly passed: boolean;
}

export interface BackfillRecallReport {
  readonly sampled: number;
  readonly hits: number;
  readonly passed: boolean;
  readonly supersededLeakCount: number;
  readonly rows: readonly BackfillRecallRow[];
}

export interface BackfillRunResult {
  readonly gaps: readonly SeatMemoryGapRow[];
  readonly sourceCounts: Readonly<Record<BackfillSourceKind, number>>;
  readonly plan: BackfillPlan;
  readonly recordedNames: readonly string[];
  readonly pinnedNames: readonly string[];
  readonly supersededExistingNames: readonly string[];
  readonly promotedToCommonNames: readonly string[];
  readonly recall: BackfillRecallReport;
  readonly ledgerMarkdown: string;
  readonly ledgerPath: string | null;
}

function normalizeQuote(text: string): string {
  return text.toLowerCase().replace(/\s+/gu, ' ').trim();
}

function quoteFingerprint(text: string): string {
  return createHash('sha256').update(normalizeQuote(text)).digest('hex').slice(0, 16);
}

function slugify(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 64);
}

function kstMMDD(iso: string): string {
  const ms = Date.parse(iso);
  const safe = Number.isFinite(ms) ? ms : 0;
  return new Date(safe + 9 * 3_600_000).toISOString().slice(5, 10).replace('-', '');
}

export function backfillCardName(item: Pick<BackfillRawSourceItem, 'slug' | 'recordedAt'>): string {
  const clean = slugify(item.slug);
  if (clean.startsWith(CROWN_CARD_PREFIX)) return clean.slice(0, 96);
  return `${CROWN_CARD_PREFIX}${kstMMDD(item.recordedAt)}-${clean}`.slice(0, 96);
}

/** Measure recording gaps across target seats (default OP · TC · UX · MK). */
export function measureSeatMemoryGaps(opts: {
  readonly memoryBase: string;
  readonly seats?: readonly string[];
  readonly nowMs: number;
}): SeatMemoryGapRow[] {
  const seats = opts.seats ?? ['OP', 'TC', 'UX', 'MK'];
  return seats.map((rawSeat) => {
    const seat = rawSeat.toUpperCase();
    const dir = seatMemoryDir(seat, opts.memoryBase);
    const entries = existsSync(dir) ? listSeatMemories(dir) : [];
    let latestMs = -1;
    let latestName: string | null = null;
    for (const entry of entries) {
      const mtime = seatMemoryUpdatedAtMs(dir, entry.file);
      if (mtime > latestMs) {
        latestMs = mtime;
        latestName = entry.name;
      }
    }
    return {
      seat,
      cardCount: entries.length,
      lastRecordedAt: latestMs >= 0 ? new Date(latestMs).toISOString() : null,
      lastCardName: latestName,
      gapDurationMs: latestMs >= 0 ? Math.max(0, opts.nowMs - latestMs) : null,
    };
  });
}

/** Collect and normalize directives from all 4 sources into a chronological candidate list. */
export function collectCrownBackfillCandidates(
  sources: BackfillSourcesInput,
  nowMs: number,
  defaultExpiryH: number,
): { readonly candidates: NormalizedBackfillCandidate[]; readonly sourceCounts: Readonly<Record<BackfillSourceKind, number>> } {
  const raw: BackfillRawSourceItem[] = [
    ...(sources.contextBus ?? []).map((item) => ({ ...item, sourceKind: 'context-bus' as const })),
    ...(sources.crownBus ?? []).map((item) => ({ ...item, sourceKind: 'crown-bus' as const })),
    ...(sources.crownDirectiveMail ?? []).map((item) => ({ ...item, sourceKind: 'crown-directive-mail' as const })),
    ...(sources.claudeOpMemory ?? []).map((item) => ({ ...item, sourceKind: 'claude-op-memory' as const })),
  ];

  const sourceCounts: Record<BackfillSourceKind, number> = {
    'context-bus': sources.contextBus?.length ?? 0,
    'crown-bus': sources.crownBus?.length ?? 0,
    'crown-directive-mail': sources.crownDirectiveMail?.length ?? 0,
    'claude-op-memory': sources.claudeOpMemory?.length ?? 0,
  };

  const normalized: NormalizedBackfillCandidate[] = raw
    .map((item) => {
      const recordedMs = Date.parse(item.recordedAt);
      const expiryMs = item.expiresAt
        ? Date.parse(item.expiresAt)
        : (Number.isFinite(recordedMs) ? recordedMs : nowMs) + defaultExpiryH * 3_600_000;
      return {
        ...item,
        targetSeats: item.targetSeats.map((s) => s.toUpperCase()),
        cardName: backfillCardName(item),
        quoteFingerprint: quoteFingerprint(item.quote),
        activeAtNow: Number.isFinite(expiryMs) && expiryMs > nowMs,
      };
    })
    .sort((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt) || a.cardName.localeCompare(b.cardName));

  return { candidates: normalized, sourceCounts };
}

/**
 * Pure planner: deduplicates against existing OP cards + directive ledger, resolves superseded
 * relations (both within candidates and against existing cards), and pins ONLY active,
 * non-superseded directives.
 */
export function planCrownBackfill(opts: {
  readonly candidates: readonly NormalizedBackfillCandidate[];
  readonly existingSeatCards: readonly SeatMemoryEntry[];
  readonly existingDirectiveCards: readonly DirectiveCard[];
}): BackfillPlan {
  const existingByName = new Map(opts.existingSeatCards.map((e) => [e.name, e]));
  const existingSources = new Set<string>([
    ...opts.existingDirectiveCards.map((c) => c.source),
    ...opts.existingSeatCards.map((e) => e.triage?.source).filter((s): s is string => Boolean(s)),
  ]);
  const existingQuoteFps = new Set<string>(
    opts.existingSeatCards.map((e) => {
      const m = /원문:\s*«([^»]+)»/u.exec(e.body);
      return m ? quoteFingerprint(m[1]!) : quoteFingerprint(e.body);
    }),
  );

  // Build map of candidate/existing names superseded by a newer active candidate.
  const supersededByWinner = new Map<string, string>();
  for (const cand of opts.candidates) {
    if (!cand.activeAtNow) continue;
    for (const oldRef of cand.supersedes ?? []) {
      const key = oldRef.trim();
      if (key) supersededByWinner.set(key, cand.cardName);
    }
  }

  const seenCandidateNames = new Set<string>();
  const seenCandidateFps = new Set<string>();
  const planned: PlannedBackfillCandidate[] = [];

  for (const cand of opts.candidates) {
    const winner = supersededByWinner.get(cand.cardName) ?? supersededByWinner.get(cand.slug);
    if (winner && winner !== cand.cardName) {
      planned.push({ candidate: cand, disposition: 'superseded', reason: `superseded by ${winner}`, supersededBy: winner });
      continue;
    }
    if (!cand.activeAtNow) {
      planned.push({ candidate: cand, disposition: 'expired', reason: 'expired before backfill window' });
      continue;
    }
    if (
      existingByName.has(cand.cardName)
      || existingSources.has(cand.sourceRef)
      || existingQuoteFps.has(cand.quoteFingerprint)
      || seenCandidateNames.has(cand.cardName)
      || seenCandidateFps.has(cand.quoteFingerprint)
    ) {
      planned.push({ candidate: cand, disposition: 'duplicate', reason: 'already present in OP memory or duplicate candidate' });
      continue;
    }
    seenCandidateNames.add(cand.cardName);
    seenCandidateFps.add(cand.quoteFingerprint);
    const shouldPin = cand.pinCandidate !== false;
    planned.push({
      candidate: cand,
      disposition: shouldPin ? 'record-pin' : 'record-unpinned',
      reason: shouldPin ? 'active directive recorded & pinned' : 'active directive recorded (not pinned)',
    });
  }

  const supersedeExisting: SupersededExistingAction[] = [];
  for (const [oldName, winnerName] of supersededByWinner.entries()) {
    const existing = existingByName.get(oldName);
    if (!existing) continue;
    if (existing.triage?.supersededBy) continue;
    supersedeExisting.push({
      existingName: existing.name,
      supersededByName: winnerName,
      reason: `superseded by ${winnerName}`,
    });
  }

  return {
    candidates: planned,
    toWrite: planned.filter((p) => p.disposition === 'record-pin' || p.disposition === 'record-unpinned'),
    duplicates: planned.filter((p) => p.disposition === 'duplicate'),
    supersededCandidates: planned.filter((p) => p.disposition === 'superseded'),
    expiredCandidates: planned.filter((p) => p.disposition === 'expired'),
    supersedeExisting,
  };
}

function seededIndices(total: number, count: number, seed: number): number[] {
  const indices = Array.from({ length: total }, (_, i) => i);
  let state = (seed >>> 0) || 1;
  for (let i = indices.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1);
    const tmp = indices[i]!;
    indices[i] = indices[j]!;
    indices[j] = tmp;
  }
  return indices.slice(0, Math.min(count, total));
}

function queryForCandidate(c: NormalizedBackfillCandidate): string {
  if (c.recallQuery?.trim()) return c.recallQuery.trim();
  return `${c.scope} ${c.quote}`.replace(/\s+/gu, ' ').trim();
}

/**
 * Isolated test-universe recall verification:
 * Samples `sampleSize` (default 5) recorded active cards deterministically by seed, queries BOTH
 * `searchSeatAndCommonMemories` and `recallSeatMemoriesForTurn` against the isolated OP seat store
 * (zero ambient `~/.claude` leakage), and verifies superseded cards do not leak into turn recall.
 */
export function verifyBackfillRecall(opts: {
  readonly opSeatDir: string;
  readonly commonDir?: string;
  readonly recordedCandidates: readonly NormalizedBackfillCandidate[];
  readonly supersededNames?: readonly string[];
  readonly sampleSize?: number;
  readonly seed?: number;
}): BackfillRecallReport {
  const count = opts.sampleSize ?? 5; // Source: #41252 MEMORY-BACKFILL-CROWN doneCriterion samples 5 cards for 5/5 recall.
  const seed = opts.seed ?? 1128;
  const pickedIdx = seededIndices(opts.recordedCandidates.length, count, seed);
  const supersededSet = new Set(opts.supersededNames ?? []);
  const rows: BackfillRecallRow[] = [];
  let supersededLeakCount = 0;

  for (const idx of pickedIdx) {
    const cand = opts.recordedCandidates[idx]!;
    const query = queryForCandidate(cand);
    const searchHits = searchSeatAndCommonMemories(query, opts.opSeatDir, opts.commonDir, opts.recordedCandidates.length);
    const searchHit = searchHits.some((h) => h.entry.name === cand.cardName);
    const recalled = recallSeatMemoriesForTurn({
      seat: 'OP',
      dir: opts.opSeatDir,
      text: query,
    });
    const turnNames = recalled?.names ?? [];
    const turnRecallHit = turnNames.includes(cand.cardName);
    for (const name of turnNames) {
      if (supersededSet.has(name)) supersededLeakCount += 1;
    }
    rows.push({
      cardName: cand.cardName,
      query,
      searchHit,
      turnRecallHit,
      passed: searchHit && turnRecallHit,
    });
  }

  const hits = rows.filter((r) => r.passed).length;
  const sampled = rows.length;
  return {
    sampled,
    hits,
    passed: sampled === count && hits === count && supersededLeakCount === 0,
    supersededLeakCount,
    rows,
  };
}

export function renderBackfillLedgerMarkdown(opts: {
  readonly dateLabel: string;
  readonly gaps: readonly SeatMemoryGapRow[];
  readonly sourceCounts: Readonly<Record<BackfillSourceKind, number>>;
  readonly plan: BackfillPlan;
  readonly recordedNames: readonly string[];
  readonly pinnedNames: readonly string[];
  readonly supersededExistingNames: readonly string[];
  readonly promotedToCommonNames: readonly string[];
  readonly recall: BackfillRecallReport;
}): string {
  const lines: string[] = [
    `# MEMORY-BACKFILL — ${CROWN} 지시 소급 기록 (${opts.dateLabel})`,
    '',
    '## 1. 공백 구간 실측 (OP · TC · UX · MK)',
    '| 자리 | 기존 카드 수 | 마지막 기록 시각 | 마지막 카드 |',
    '|---|---|---|---|',
    ...opts.gaps.map((g) => `| ${g.seat} | ${g.cardCount} | ${g.lastRecordedAt ?? '없음'} | ${g.lastCardName ?? '-'} |`),
    '',
    '## 2. 원천 전수 건수',
    '| 원천 | 건수 |',
    '|---|---|',
    `| context-bus | ${opts.sourceCounts['context-bus']} |`,
    `| crown-bus | ${opts.sourceCounts['crown-bus']} |`,
    `| crown-directive-mail | ${opts.sourceCounts['crown-directive-mail']} |`,
    `| claude-op-memory | ${opts.sourceCounts['claude-op-memory']} |`,
    '',
    '## 3. 후보 표 (원문 · 시각 · 출처 · 대상 자리 · 상태)',
    '| 카드 | 원문 | 시각 | 출처 | 대상 자리 | 상태 |',
    '|---|---|---|---|---|---|',
    ...opts.plan.candidates.map((p) => {
      const status = p.disposition === 'record-pin'
        ? '기록+고정'
        : p.disposition === 'record-unpinned'
          ? '기록'
          : p.disposition === 'superseded'
            ? `대체됨(${p.supersededBy ?? ''})`
            : p.disposition === 'duplicate'
              ? '중복제거'
              : '만료';
      return `| ${p.candidate.cardName} | ${p.candidate.quote.replace(/\|/gu, '/')} | ${p.candidate.recordedAt} | ${p.candidate.sourceKind}:${p.candidate.sourceRef} | ${p.candidate.targetSeats.join(',')} | ${status} |`;
    }),
    '',
    '## 4. 대체됨 표시 및 기록/고정 요약',
    `- OP 신규 기록: ${opts.recordedNames.length}건`,
    `- OP 고정(현재 유효분만): ${opts.pinnedNames.length}건`,
    `- 기존 카드 대체됨 표시: ${opts.supersededExistingNames.length}건 (${opts.supersededExistingNames.join(', ') || '없음'})`,
    `- 공통 승격: ${opts.promotedToCommonNames.length}건`,
    '',
    '## 5. 시험 우주 회상 시험',
    `- 결과: ${opts.recall.hits}/${opts.recall.sampled} (${opts.recall.passed ? 'PASS' : 'FAIL'} · 대체됨 누출 ${opts.recall.supersededLeakCount})`,
    ...opts.recall.rows.map((r) => `- ${r.cardName}: search=${r.searchHit ? 'hit' : 'miss'} · turnRecall=${r.turnRecallHit ? 'hit' : 'miss'}`),
    '',
  ];
  return lines.join('\n');
}

/**
 * End-to-end MEMORY-BACKFILL-CROWN runner (works in any isolated test universe or live stateRoot).
 */
export function runCrownMemoryBackfill(opts: {
  readonly stateRoot: string;
  readonly memoryBase?: string;
  readonly sources: BackfillSourcesInput;
  readonly seats?: readonly string[];
  readonly now?: Date;
  readonly policy?: CrownDirectivePolicy;
  readonly ledgerPath?: string | null;
  readonly sampleSize?: number;
  readonly seed?: number;
}): BackfillRunResult {
  const now = opts.now ?? new Date();
  const nowMs = now.getTime();
  const policy = opts.policy ?? loadCrownDirectivePolicy();
  const memoryBase = opts.memoryBase ?? join(opts.stateRoot, 'elanous', 'memory');
  const opSeatDir = seatMemoryDir(policy.memorySeat, memoryBase);
  const commonDir = join(memoryBase, '_common');
  mkdirSync(opSeatDir, { recursive: true });
  mkdirSync(commonDir, { recursive: true });

  const gaps = measureSeatMemoryGaps({ memoryBase, seats: opts.seats, nowMs });
  const { candidates, sourceCounts } = collectCrownBackfillCandidates(opts.sources, nowMs, policy.defaultExpiryH);
  const existingSeatCards = listSeatMemories(opSeatDir);
  const existingDirectiveCards = readDirectiveCards(opts.stateRoot);

  const plan = planCrownBackfill({ candidates, existingSeatCards, existingDirectiveCards });
  const recordedNames: string[] = [];
  const pinnedNames: string[] = [];
  const supersededExistingNames: string[] = [];
  const promotedToCommonNames: string[] = [];
  const recordedCandidates: NormalizedBackfillCandidate[] = [];

  for (const planned of plan.toWrite) {
    const c = planned.candidate;
    const card = directiveCardOf(
      {
        source: c.sourceRef,
        quote: c.quote,
        scope: c.scope,
        shape: c.shape ?? (c.expiresAt ? { seats: c.targetSeats, only: [], never: [], until: c.expiresAt } : null),
        recordedAt: c.recordedAt,
      },
      policy,
    );
    if (isActive(card, nowMs)) {
      recordDirectiveCard(opts.stateRoot, card);
    }
    const supersedesLines = (c.supersedes ?? []).map((s) => `supersedes: ${s}`);
    const body = [
      directiveMemoryBody(card),
      `출처 구분: ${c.sourceKind} (${c.sourceRef})`,
      ...supersedesLines,
    ].join('\n');
    const saved = saveSeatMemory(
      {
        name: c.cardName,
        description: directiveMemoryDescription(card),
        type: 'feedback',
        body,
      },
      opSeatDir,
      policy.memorySeat,
      {
        origin: 'crown-backfill',
        now,
        meta: {
          kind: policy.memoryKind as never,
          scope: policy.memoryScope as never,
          sourceEventId: c.sourceRef,
          reason: `${CROWN} 소급 기록`,
        },
      },
    );
    if (!saved.ok) continue;
    recordedNames.push(c.cardName);
    recordedCandidates.push(c);
    if (planned.disposition === 'record-pin') {
      const pinned = pinSeatMemory(c.cardName, opSeatDir);
      if (pinned.ok) pinnedNames.push(c.cardName);
    }
    const allFourSeats = ['OP', 'TC', 'UX', 'MK'].every((s) => c.targetSeats.includes(s));
    if (c.targetSeats.includes('ALL') || allFourSeats) {
      const promoted = promoteSeatMemoryToCommon(c.cardName, opSeatDir, commonDir);
      if (promoted.ok) promotedToCommonNames.push(c.cardName);
    }
  }

  for (const sup of plan.supersedeExisting) {
    const marked = markSeatMemorySuperseded(sup.existingName, sup.supersededByName, opSeatDir, now);
    if (marked.ok) supersededExistingNames.push(sup.existingName);
  }

  const recall = verifyBackfillRecall({
    opSeatDir,
    commonDir,
    recordedCandidates,
    supersededNames: supersededExistingNames,
    sampleSize: opts.sampleSize ?? 5,
    seed: opts.seed ?? 1128,
  });

  const dateLabel = now.toISOString().slice(0, 10);
  const ledgerMarkdown = renderBackfillLedgerMarkdown({
    dateLabel,
    gaps,
    sourceCounts,
    plan,
    recordedNames,
    pinnedNames,
    supersededExistingNames,
    promotedToCommonNames,
    recall,
  });

  let writtenLedgerPath: string | null = null;
  if (opts.ledgerPath) {
    mkdirSync(dirname(opts.ledgerPath), { recursive: true });
    writeFileSync(opts.ledgerPath, ledgerMarkdown, 'utf8');
    writtenLedgerPath = opts.ledgerPath;
  }

  return {
    gaps,
    sourceCounts,
    plan,
    recordedNames,
    pinnedNames,
    supersededExistingNames,
    promotedToCommonNames,
    recall,
    ledgerMarkdown,
    ledgerPath: writtenLedgerPath,
  };
}
