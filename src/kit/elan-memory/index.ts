// kit/elan-memory — ELAN-V2 memory.write_hook (`kit:elan-memory.after-outcome` · 내부 문서 `ELAN-V2` §1 · §5 · cell ELAN-MEMORY-WRITE-HOOK).
//
// S: before ELAN-V2, only immune first aid wrote T-memory rows on incident treatment; other Elans closed incidents and forgot
//    what healed them, repeating the multi-step discovery delay on every re-injection.
// C: ELAN-V2 declares `v2.memory.write_hook: kit:elan-memory.after-outcome` for every Elan — an Elan with the hook must record
//    a reusable lesson row when an incident closes and recall it immediately to cut MTTR, while an Elan without a `v2:` block
//    must keep running and be reported (never crashed).
// A: one pure/file-backed hook processor (`afterOutcomeWriteHook`) ⊕ one `v2:` parser (`parseElanV2Spec`) ⊕ one reflex lookup
//    (`recallOutcomeLesson`) driven by the real supervisor runtime (`runtime.ts` · `supervisor.ts`) or direct hook callers.
import { enforceCap, type AgentMemory, type Lesson } from '../../loop-agent/memory.js';

export const ELAN_MEMORY_WRITE_HOOK_ID = 'kit:elan-memory.after-outcome';
export const V2_OUTCOME_PATTERN_PREFIX = 'v2-outcome:';
export const MEMORY_UNAVAILABLE_MESSAGE = 'Memory is unavailable; operation is continuing without it.';

export interface ElanV2MemorySpec {
  readonly writeHook: string;
}

export interface ElanV2Spec {
  readonly memory: ElanV2MemorySpec;
}

export interface ElanV2ParseResult {
  readonly hasV2Block: boolean;
  readonly spec: ElanV2Spec | null;
  readonly errors: readonly string[];
}

export interface ElanOutcomeEvent {
  readonly incidentKey: string;
  readonly action: string;
  readonly target: string;
  readonly closed: boolean;
  readonly outcome: 'healed' | 'acted' | 'failed' | 'open';
  readonly at: string;
  readonly mttrMin?: number;
  readonly note?: string;
}

export interface NonCompliantElanReport {
  readonly agentId: string;
  readonly address: string;
  readonly reason: 'missing-v2-block' | 'missing-write-hook' | 'unsupported-write-hook';
  readonly writeHook: string | null;
  readonly at: string;
}

export interface ElanMemoryWriteHookResult {
  readonly agentId: string;
  readonly address: string;
  readonly compliant: boolean;
  readonly status: 'recorded' | 'non-compliant-reported' | 'unsupported-hook' | 'no-closed-event';
  readonly reason: string | null;
  readonly at: string;
  readonly wrote: number;
  readonly lessonIds: readonly string[];
  readonly report: NonCompliantElanReport | null;
}

export interface AfterOutcomeWriteHookInput {
  readonly agentId: string;
  readonly address: string;
  readonly supervisor?: string;
  readonly memory: AgentMemory;
  readonly hasV2Block: boolean;
  readonly writeHook?: string | null;
  readonly events: readonly ElanOutcomeEvent[];
  readonly now: Date;
  readonly onNonCompliant?: (report: NonCompliantElanReport) => void;
}

export interface RecalledOutcomeLesson {
  readonly lesson: Lesson;
  readonly incidentKey: string;
  readonly action: string;
  readonly target: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Parse `agent.yaml` `v2:` memory hook contract. Absent `v2:` returns `hasV2Block: false` with 0 errors (additive migration). */
export function parseElanV2Spec(rawV2: unknown): ElanV2ParseResult {
  if (rawV2 === undefined) return { hasV2Block: false, spec: null, errors: [] };
  const errors: string[] = [];
  if (!isObj(rawV2)) {
    return { hasV2Block: true, spec: null, errors: ['v2: must be a mapping carrying memory.write_hook'] };
  }
  const mem = isObj(rawV2.memory) ? rawV2.memory : null;
  const rawHook = typeof mem?.write_hook === 'string' ? mem.write_hook.trim() : '';
  if (!mem || !rawHook) {
    errors.push('v2.memory.write_hook is required when v2: is declared (e.g. kit:elan-memory.after-outcome)');
    return { hasV2Block: true, spec: null, errors };
  }
  return {
    hasV2Block: true,
    spec: { memory: { writeHook: rawHook } },
    errors,
  };
}

export const outcomeLessonPattern = (incidentKey: string): string =>
  `${V2_OUTCOME_PATTERN_PREFIX}${incidentKey.trim()}`;

const nextLessonId = (rows: readonly Lesson[]): string =>
  `L-${rows.reduce((max, r) => Math.max(max, Number(/^L-(\d+)$/u.exec(r.id)?.[1] ?? 0)), 0) + 1}`;

const formatOutcomeLessonText = (e: ElanOutcomeEvent): string => {
  const mttr = typeof e.mttrMin === 'number' && Number.isFinite(e.mttrMin) ? ` mttr=${e.mttrMin}m` : '';
  const detail = e.note ? ` · ${e.note}` : '';
  return `[v2:outcome action=${e.action} target=${e.target}${mttr}] ${e.incidentKey} closed (${e.outcome})${detail}`.slice(0, 400);
};

/** Real `kit:elan-memory.after-outcome` entry point: records active lessons on closed incident outcomes for compliant
 *  v2 Elans, reports non-compliant Elans without crashing, and leaves non-closed/non-matching events untouched. */
export function afterOutcomeWriteHook(input: AfterOutcomeWriteHookInput): ElanMemoryWriteHookResult {
  const at = input.now.toISOString();
  const address = (input.address || input.agentId).toUpperCase();
  const hook = input.writeHook?.trim() || null;

  if (!input.hasV2Block || !hook) {
    const reason = !input.hasV2Block ? 'missing-v2-block' : 'missing-write-hook';
    const report: NonCompliantElanReport = { agentId: input.agentId, address, reason, writeHook: hook, at };
    try { input.onNonCompliant?.(report); } catch { /* reporting never crashes the elan */ }
    return {
      agentId: input.agentId, address, compliant: false, status: 'non-compliant-reported',
      reason, at, wrote: 0, lessonIds: [], report,
    };
  }

  if (hook !== ELAN_MEMORY_WRITE_HOOK_ID) {
    const report: NonCompliantElanReport = { agentId: input.agentId, address, reason: 'unsupported-write-hook', writeHook: hook, at };
    try { input.onNonCompliant?.(report); } catch { /* reporting never crashes the elan */ }
    return {
      agentId: input.agentId, address, compliant: false, status: 'unsupported-hook',
      reason: `unsupported write_hook: ${hook}`, at, wrote: 0, lessonIds: [], report,
    };
  }

  const closed = input.events.filter(
    (e) => e.closed && (e.outcome === 'healed' || e.outcome === 'acted') && e.incidentKey.trim() && e.action.trim(),
  );
  if (!closed.length) {
    return {
      agentId: input.agentId, address, compliant: true, status: 'no-closed-event',
      reason: null, at, wrote: 0, lessonIds: [], report: null,
    };
  }

  const rows = [...input.memory.lessons()];
  const lessonIds: string[] = [];
  let wrote = 0;

  for (const event of closed) {
    const pattern = outcomeLessonPattern(event.incidentKey);
    const text = formatOutcomeLessonText(event);
    const existingIdx = rows.findIndex((r) => r.pattern === pattern && r.status !== 'rejected' && r.status !== 'decayed');
    if (existingIdx >= 0) {
      const existing = rows[existingIdx]!;
      rows[existingIdx] = {
        ...existing,
        text,
        hits: existing.hits + 1,
        lastUsedAt: at,
        status: 'active',
        decidedBy: ELAN_MEMORY_WRITE_HOOK_ID,
        decidedAt: at,
      };
      lessonIds.push(existing.id);
      wrote += 1;
    } else {
      const lesson: Lesson = {
        id: nextLessonId(rows),
        at,
        text,
        pattern,
        from: `v2:${address}`,
        status: 'active',
        hits: 0,
        lastUsedAt: at,
        decidedBy: ELAN_MEMORY_WRITE_HOOK_ID,
        decidedAt: at,
      };
      rows.push(lesson);
      lessonIds.push(lesson.id);
      wrote += 1;
    }
    input.memory.appendCase({
      at,
      kind: 'v2-memory-write',
      subject: event.incidentKey,
      why: text,
      refs: [`hook:${ELAN_MEMORY_WRITE_HOOK_ID}`, `action:${event.action}:${event.target}`],
      decidedBy: address,
      supervisedBy: input.supervisor ?? address,
    });
  }

  input.memory.writeLessons(enforceCap(rows, input.now));
  return {
    agentId: input.agentId, address, compliant: true, status: 'recorded',
    reason: null, at, wrote, lessonIds, report: null,
  };
}

/** Recall a learned v2 outcome lesson for `incidentKey` so re-injection skips discovery steps and cuts MTTR.
 * A memory read is optional: an unreadable ledger is a miss, not an Elan failure. */
export function recallOutcomeLesson(
  memory: AgentMemory,
  incidentKey: string,
  onMemoryUnavailable?: (message: string) => void,
): RecalledOutcomeLesson | null {
  let lessons: Lesson[];
  try {
    lessons = memory.lessons();
  } catch {
    try { onMemoryUnavailable?.(MEMORY_UNAVAILABLE_MESSAGE); } catch { /* reporting never crashes the elan */ }
    return null;
  }
  const pattern = outcomeLessonPattern(incidentKey);
  const lesson = lessons.find((l) => l.pattern === pattern && l.status === 'active');
  if (!lesson) return null;
  const m = /^\[v2:outcome action=([^\s\]]+) target=([^\s\]]+)/u.exec(lesson.text);
  if (!m?.[1] || !m[2]) return null;
  return {
    lesson,
    incidentKey,
    action: m[1],
    target: m[2],
  };
}
