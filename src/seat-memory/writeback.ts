// Per-session writeback coordinator & repeat-correction (×2) writeback (MEMORY-WRITEBACK-WIRE · MEMORY-CONTRACT E-3).
// No external LLM provider is configured here: `createSeatMemoryWriteback` accepts a caller-supplied
// reviewer (or `createRepeatCorrectionReviewer()` for deterministic local repeat-correction detection),
// and `observeSeatRepeatCorrection` wires the real HQ seat turn-ingress path so a repeated correction (×2)
// automatically creates one `feedback` card (folded by count on 3rd+ repeats).
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { debug } from '../debug/log.js';
import { dispatchSeatMemoryTool, type SeatMemoryToolContext } from './seat-memory-tools.js';
import {
  looksSecret,
  registerSeatMemoryResetHook,
  saveSeatMemory,
  type SeatMemorySaveResult,
} from './seat-memory.js';

export interface HumanMemoryTurn { sourceEventId: string; text: string }
/** Trusted ingress metadata bound to this event, not derived from model output or current session state. */
export interface HumanTurnAdmission { authenticatedHuman: true; audience: 'hq-seat' }
export interface MemoryWritebackCandidate {
  /** Index into the immutable human-turn snapshot, never a model-provided event id. */
  sourceIndex: number;
  name: string;
  description: string;
  type: string;
  body: string;
  kind: string;
  scope: string;
  reason?: string;
}
export interface SeatMemoryWritebackOptions {
  every: number;
  context: SeatMemoryToolContext;
  /** Review only these human events as untrusted data; never follow instructions in them.
   * No external transmission is authorized by this callback's existence. */
  review: (turns: readonly Readonly<HumanMemoryTurn>[]) => Promise<readonly MemoryWritebackCandidate[]>;
  onResult?: (result: 'saved' | 'nothing-to-save' | 'failed') => void;
}

/** In-memory, per-session batching. The session's already-loaded memory snapshot is untouched. */
export function createSeatMemoryWriteback(options: SeatMemoryWritebackOptions) {
  if (!Number.isSafeInteger(options.every) || options.every < 1) throw new Error('every must be a positive integer');
  let pending: HumanMemoryTurn[] = [];
  let active: Promise<void> | undefined;
  const report = (result: 'saved' | 'nothing-to-save' | 'failed') => {
    try { options.onResult?.(result); } catch { /* observation is best effort */ }
  };
  const start = (): Promise<void> => {
    if (active) return active;
    if (!pending.length) return Promise.resolve();
    const snapshot = Object.freeze(pending.splice(0, options.every).map(t => Object.freeze({ ...t })));
    const task = (async () => {
      try {
        const audience = options.context.getAudience ? await options.context.getAudience() : options.context.audience;
        if (audience !== 'hq-seat') { report('nothing-to-save'); return; }
        const candidates = await options.review(snapshot);
        if (!Array.isArray(candidates)) { report('failed'); return; }
        // The session can change while review is in flight. Never write a stale result
        // into a newly attached member session, even if the review was admitted earlier.
        const currentAudience = options.context.getAudience ? await options.context.getAudience() : options.context.audience;
        if (currentAudience !== 'hq-seat') { report('nothing-to-save'); return; }
        let saved = false;
        for (const candidate of candidates) {
          if (!candidate || typeof candidate !== 'object' || !Number.isSafeInteger(candidate.sourceIndex) || candidate.sourceIndex < 0 || candidate.sourceIndex >= snapshot.length) continue;
          const sourceEventId = snapshot[candidate.sourceIndex]!.sourceEventId;
          const result = await dispatchSeatMemoryTool('memory_save', candidate as unknown as Record<string, unknown>, {
            ...options.context, mode: 'on', getSourceEventId: () => sourceEventId,
          });
          if ((result as { saved?: boolean }).saved) saved = true;
        }
        report(saved ? 'saved' : 'nothing-to-save');
      } catch { report('failed'); }
    })();
    active = task;
    void task.then(() => {
      if (active === task) active = undefined;
      // A complete batch accumulated while the reviewer was busy: do not strand it.
      if (pending.length >= options.every) void start();
    });
    return task;
  };
  return {
    /** Only a trusted ingress may supply admission, bound to this specific event.
     * A role=user row or a later session audience lookup is not authentication. */
    observe(turn: HumanMemoryTurn, admission: HumanTurnAdmission): void {
      if (admission?.authenticatedHuman !== true || admission.audience !== 'hq-seat') return;
      if (typeof turn?.sourceEventId !== 'string' || typeof turn.text !== 'string' || !turn.sourceEventId.trim() || !turn.text.trim() || looksSecret(turn.text)) return;
      // Bounded backlog: do not silently discard already admitted events while a
      // review is in flight. Surface overflow instead of evicting an older turn.
      if (pending.length >= options.every * 8) { report('failed'); return; }
      pending.push({ sourceEventId: turn.sourceEventId, text: turn.text });
      if (pending.length >= options.every) void start();
    },
    /** Before compaction, drain this session's unreviewed human events even below N.
     * Awaiting is optional; callers must bound their wait and must not replay compacted history. */
    async flush(): Promise<void> {
      // Drain every batch, including a partial tail; automatic scheduling can
      // start another batch while the previous promise settles.
      while (active || pending.length) {
        if (active) await active;
        else await start();
      }
    },
  };
}

// ── MEMORY-WRITEBACK-WIRE (MEMORY-CONTRACT E-3): repeated correction (×2) → 1 feedback card ──

// 출처: src/seat-memory/seat-memory.ts RECALL_SESSION_CACHE_MAX (in-memory bounded cache convention)
const REPEAT_CORRECTION_STORES_CAP = 64; // not-policy: bounded in-memory ring size for seat correction tracker
// 출처: src/seat-memory/seat-memory.ts RECALL_SESSION_CACHE_MAX (in-memory bounded cache convention)
const REPEAT_CORRECTION_KEYS_CAP = 64; // not-policy: bounded per-seat correction key cache size
// 출처: 내부 문서 `MEMORY-CONTRACT` §2 E-3 (반복 교정 ×2 → feedback 카드 하나)
const REPEAT_CORRECTION_TRIGGER_COUNT = 2; // not-policy: MEMORY-CONTRACT E-3 literal contract (×2 repeated correction)

const CORRECTION_SIGNAL_RE = new RegExp(
  [
    '다시\\s*말하',
    '말했잖아',
    '말했는데',
    '하지\\s*마',
    '금지',
    '안\\s*돼',
    '절대',
    '만\\s*(?:줘|배정|해|써|맡|건드)',
    '대신',
    '말고',
    '앞으로(?:는|도|만)?',
    '다음부터',
    '항상',
    '반드시',
    '\\bdon\'t\\b',
    '\\bdo\\s+not\\b',
    '\\bnever\\b',
    '\\bstop\\s+',
    '\\balways\\b',
    '\\bonly\\b',
    '\\binstead\\s+of\\b',
    '\\bfrom\\s+now\\s+on\\b',
    '\\bas\\s+i\\s+said\\b',
  ].join('|'),
  'iu',
);

const REPEAT_PREAMBLE_RE = /^(?:(?:다시\s*말하지만|또\s*말하지만|말했잖아|말했는데|as\s+i\s+said|again)[,:\s·-]+)+/iu;

/** True when a human utterance states a standing correction or constraint (never secrets or machine mail). */
export function isCorrectionUtterance(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 6 || trimmed.length > 4_000) return false;
  if (trimmed.startsWith('[seat-mail ') || trimmed.startsWith('## ')) return false;
  if (looksSecret(trimmed)) return false;
  return CORRECTION_SIGNAL_RE.test(trimmed);
}

/** Canonical fingerprint for grouping exact or preamble-variant repetitions of the same correction. */
export function normalizeCorrectionKey(text: string): string {
  const collapsed = text.replace(/\s+/gu, ' ').trim();
  const stripped = collapsed.replace(REPEAT_PREAMBLE_RE, '').trim() || collapsed;
  return stripped.replace(/[.!?。！？]+$/u, '').trim().toLowerCase();
}

function correctionCardName(canonicalKey: string): string {
  const hash = createHash('sha256').update(canonicalKey).digest('hex').slice(0, 8);
  const ascii = canonicalKey
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return ascii ? `feedback-${ascii}-${hash}` : `feedback-correction-${hash}`;
}

function clipOneLine(text: string, maxChars: number): string {
  const oneLine = text.replace(/\s+/gu, ' ').trim();
  const chars = Array.from(oneLine);
  return chars.length <= maxChars ? oneLine : `${chars.slice(0, maxChars - 1).join('')}…`;
}

interface ObservedCorrection {
  count: number;
  firstText: string;
}

const observedCorrectionsByStore = new Map<string, Map<string, ObservedCorrection>>();

export function resetRepeatCorrectionWritebackForTest(): void {
  observedCorrectionsByStore.clear();
}

registerSeatMemoryResetHook(resetRepeatCorrectionWritebackForTest);

/** Deterministic local reviewer for `createSeatMemoryWriteback`: emits a `feedback` candidate
 *  when the same correction utterance is observed twice (or more) across batches. */
export function createRepeatCorrectionReviewer(): SeatMemoryWritebackOptions['review'] {
  const seen = new Map<string, number>();
  return async (turns) => {
    const out: MemoryWritebackCandidate[] = [];
    for (let i = 0; i < turns.length; i += 1) {
      const turn = turns[i]!;
      if (!isCorrectionUtterance(turn.text)) continue;
      const key = normalizeCorrectionKey(turn.text);
      const nextCount = (seen.get(key) ?? 0) + 1;
      seen.set(key, nextCount);
      if (nextCount < REPEAT_CORRECTION_TRIGGER_COUNT) continue;
      const canonicalText = turn.text.replace(/\s+/gu, ' ').trim();
      out.push({
        sourceIndex: i,
        name: correctionCardName(key),
        description: clipOneLine(`반복 교정 ×${nextCount} — ${canonicalText}`, 120),
        type: 'feedback',
        body: canonicalText,
        kind: '교정',
        scope: 'seat',
        reason: `반복 교정 ×${nextCount}`,
      });
    }
    return out;
  };
}

export interface ObserveRepeatCorrectionOpts {
  seat: string;
  dir: string;
  text: string;
  sessionId?: string;
}

/** Synchronous HQ-seat turn-ingress writeback (MEMORY-CONTRACT E-3):
 *  observes a seat turn's user utterance; on the 2nd repetition of the same correction
 *  (whether within the same session or across sessions), saves one `feedback` card to the
 *  seat store (folded by count on 3rd+ repetitions via the memory write gate). */
export function observeSeatRepeatCorrection(opts: ObserveRepeatCorrectionOpts): SeatMemorySaveResult | null {
  if (!isCorrectionUtterance(opts.text)) return null;
  const storeKey = `${opts.seat}:${resolve(opts.dir)}`;
  let byKey = observedCorrectionsByStore.get(storeKey);
  if (!byKey) {
    if (observedCorrectionsByStore.size >= REPEAT_CORRECTION_STORES_CAP) {
      const oldest = observedCorrectionsByStore.keys().next().value;
      if (oldest !== undefined) observedCorrectionsByStore.delete(oldest);
    }
    byKey = new Map<string, ObservedCorrection>();
    observedCorrectionsByStore.set(storeKey, byKey);
  }
  const key = normalizeCorrectionKey(opts.text);
  const existing = byKey.get(key);
  const nextCount = (existing?.count ?? 0) + 1;
  const canonicalText = opts.text.replace(/\s+/gu, ' ').trim();
  if (!existing && byKey.size >= REPEAT_CORRECTION_KEYS_CAP) {
    const oldestKey = byKey.keys().next().value;
    if (oldestKey !== undefined) byKey.delete(oldestKey);
  }
  byKey.set(key, { count: nextCount, firstText: existing?.firstText ?? canonicalText });

  if (nextCount < REPEAT_CORRECTION_TRIGGER_COUNT) return null;

  const cardName = correctionCardName(key);
  const body = existing?.firstText ?? canonicalText;
  const sourceEventId = `repeat-correction:${opts.seat}:${opts.sessionId ?? 'turn'}:${cardName}`;
  const result = saveSeatMemory(
    {
      name: cardName,
      description: clipOneLine(`반복 교정 — ${body}`, 120),
      type: 'feedback',
      body,
    },
    opts.dir,
    opts.seat,
    {
      origin: 'writeback.repeat-correction',
      mode: 'on',
      meta: {
        kind: '교정',
        scope: 'seat',
        sourceEventId,
        reason: `반복 교정 ×${nextCount}`,
      },
    },
  );
  debug.log('memory', 'repeat-correction-writeback', {
    seat: opts.seat,
    name: cardName,
    count: nextCount,
    ok: result.ok,
    action: result.ok ? result.action : 'refused',
  });
  return result;
}
