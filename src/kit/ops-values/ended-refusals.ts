// VALUE-END-IS-ASKED, third part. 12-30 15:00 the list of brains for rented servers ended: the relay refused `spot-scope` 91 times in ten minutes (6 in the ten
// before), and at 15:34 the switch of their key ended: `unauthorized` 516 times (3 before). Nothing said that both had one cause, a value past its time.
// 세 얼굴: 관측 = the relay's own record of refusals · 판단 근거 = `ended_refusals` in ops-values.yaml ⊕ the ledger row that ended · 수복과 인계 = one failure that names the key.
// It runs in the Guardian's pass every three minutes, not in the relay: the failure inbox is read whole under a lock, and turns must not wait for it.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { recordFailure } from '../failure-inbox/index.js';
import { readTailRows } from '../pipeline-check/probes.js';
import { showRows } from './door.js';
import { wentBack } from './expiry-notice.js';
import type { EndedRefusals } from './index.js';
import { loadOpsRegistry } from './reader.js';

const MINUTE = 60_000; // not-policy: unit conversion
export interface RefusalRise { readonly code: string; readonly now: number; readonly before: number }

/** Pure: refusal codes that rose in the last window against the window before it, the largest first. */
export function refusalRises(rows: readonly Record<string, unknown>[], rule: EndedRefusals, nowMs: number): RefusalRise[] {
  const seen = new Map<string, [number, number]>(), window = rule.windowMin * MINUTE;
  for (const r of rows) {
    const age = nowMs - Date.parse(String(r.at));
    if (r.outcome !== 'refused' || typeof r.code !== 'string' || !(age >= 0 && age < 2 * window)) continue;
    const n = seen.get(r.code) ?? [0, 0]; n[age < window ? 0 : 1]++; seen.set(r.code, n);
  }
  return [...seen].flatMap(([code, [now, before]]) => now >= rule.atLeast && now >= rule.times * before ? [{ code, now, before }] : []).sort((a, b) => b.now - a.now);
}

const say = (v: unknown): string => String(typeof v === 'string' ? v : JSON.stringify(v ?? null)).slice(0, 80); // not-policy: one readable line
/** One failure per code and ended value: the rise beside what ended shortly before it. Returns the lines, also of a rise that was already recorded. */
export function nameEndedValues(stateRoot: string, now: Date): string[] {
  const { reg, error } = loadOpsRegistry(), rule = reg?.endedRefusals, book = join(stateRoot, 'brain-relay', 'audit.jsonl');
  if (error && !error.startsWith('ENOENT:')) throw new Error(`ops-values registry: ${error}`);
  if (!rule || !existsSync(book)) return [];
  const ended = wentBack(showRows({ stateRoot, now }).rows, +now - rule.endedWithinMin * MINUTE);
  if (!ended.length) return [];
  return refusalRises(readTailRows(book, 8_388_608), rule, +now).map(r => { // not-policy: twenty minutes were under 1 MB on 12-30
    const values = ended.map(v => `${v.key} (${say(v.value)} until ${v.until}, now ${say(v.after)})`).join(' · ');
    const line = `Relay refusals «${r.code}»: ${r.now} in ${rule.windowMin} minutes, ${r.before} in the ${rule.windowMin} before. Ended shortly before: ${values}`;
    recordFailure(line, { kind: 'loop', ref: 'resource-lease', handoff: 'resource-lease', by: 'BRAIN-RELAY', signature: `relay-refusals:${r.code}`, priority: 'P1',
      source: `${r.code}:${ended.map(v => `${v.key}@${v.until}`).join()}`, evidence: `${book} · eln ops-value show · put it back: eln ops-value set '<key>' '<value>' --by <seat> --until <time>` }, stateRoot, +now, 'once');
    return line;
  });
}
