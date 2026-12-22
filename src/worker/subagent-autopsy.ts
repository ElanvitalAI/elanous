// Observation: one failure receipt per job in the instance's immune B ledger.
// Judgment: structured runtime facts form the signature; raw prompts/errors are never persisted.
// Recovery: retry the write once; a second distinct job teaches one deduplicated lesson.
import { readMemory, recordMemory } from '../kit/immune/memory-ledger.js';
import type { MemoryRow } from '../kit/immune/types.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';

export interface SubagentAutopsyFacts {
  readonly level: 'L0' | 'L1' | 'L2a' | 'L2b' | 'L3' | 'unknown';
  readonly body: 'subagent';
  /** null means the runtime did not report tool refusals. */
  readonly refusedTools: readonly string[] | null;
  readonly promotionReason: string | null;
  readonly brain: string | null;
  readonly failureClass: string;
}
export interface SubagentAutopsyPort {
  read(): MemoryRow[];
  write(row: MemoryRow): void;
}
export function subagentAutopsyPort(root = effectiveInstanceRoot()): SubagentAutopsyPort {
  return { read: () => readMemory(root), write: row => recordMemory(row, root) };
}

/** Synchronous read/write is serialized for the in-process subagent body. A retry
 * re-reads durable receipts, including a write that succeeded before throwing. */
export function recordSubagentAutopsy(job: string, facts: SubagentAutopsyFacts, port: SubagentAutopsyPort): void {
  const signature = JSON.stringify([facts.level, facts.body, facts.failureClass,
    facts.refusedTools === null ? null : [...new Set(facts.refusedTools)].sort(), facts.promotionReason, facts.brain]);
  const key = `subagent-autopsy:${job}`;
  const lessonKey = `subagent-lesson:${signature}`;
  const at = new Date().toISOString();
  for (let attempt = 0; ; attempt++) {
    try {
      const rows = port.read();
      const failures = rows.filter(row => row.body.type === 'subagent-autopsy' && row.body.signature === signature);
      if (!rows.some(row => row.key === key)) {
        const row: MemoryRow = { kind: 'b-memory', key, at, body: { type: 'subagent-autopsy', job, signature, ...facts } };
        port.write(row);
        failures.push(row);
      }
      if (new Set(failures.map(row => row.key)).size >= 2 && !rows.some(row => row.key === lessonKey)) {
        port.write({ kind: 'b-memory', key: lessonKey, at, body: { type: 'subagent-lesson', signature,
          evidence: failures.slice(0, 2).map(row => row.key), suggestion: 'Review repeated subagent failure before reusing this capsule configuration.' } });
      }
      return;
    } catch (error) {
      if (attempt === 1) throw error;
    }
  }
}
