// HOST-SCHEDULE-INTERNAL — the one event door into the trigger registry (내부 문서 `HOST-SCHEDULE-INTERNAL` §3).
//
// A condition trigger already reads ledgers through `event: { ledger, match }` atoms (trigger-conditions.ts); what was
// missing is ONE place any producer (nexus · bus · mail · a land/rail signal · a script) appends to, and «tick the
// waiting triggers now» instead of «wait for the next beat». `eln loop trigger emit <topic> --data k=v` = append here, then
// tick every trigger whose event atom reads this ledger and matches the row (`triggersForEvent`). Dedupe stays the
// registry's: the row id is the fired key, so one event fires a trigger once.
//
// 세 얼굴: 관측 = this ledger (one JSON row per event · id · at · topic) ⊕ the loop-log line of the emit / 판단 근거 = the
//          trigger's own `event` atom / 수복과 인계 = a trigger that missed the immediate tick still sees the row on the next beat.
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type EventScalar = string | number | boolean;
export interface TriggerEventRow { id: string; at: string; topic: string; [field: string]: EventScalar }

/** `{stateRoot}/loops/trigger-events.jsonl` — what a trigger names as `event: { ledger: '{stateRoot}/loops/trigger-events.jsonl', match: { topic: … } }`. */
export const TRIGGER_EVENT_LEDGER = '{stateRoot}/loops/trigger-events.jsonl';
export const triggerEventLedgerPath = (stateRoot: string): string => join(stateRoot, 'loops', 'trigger-events.jsonl');

const TOPIC = /^[a-z][\w.:-]{0,79}$/u;

/** Append one event row (O_APPEND — concurrent producers never interleave a line). Throws on a bad topic or a reserved field. */
export function appendTriggerEvent(ledger: string, topic: string, fields: Record<string, EventScalar>, now = new Date()): TriggerEventRow {
  if (!TOPIC.test(topic)) throw new Error(`event topic must match ${TOPIC.source}: ${topic}`);
  for (const k of Object.keys(fields)) if (k === 'id' || k === 'at' || k === 'topic') throw new Error(`event field ${k} is reserved`);
  const row: TriggerEventRow = { ...fields, id: randomUUID(), at: now.toISOString(), topic };
  mkdirSync(dirname(ledger), { recursive: true });
  appendFileSync(ledger, `${JSON.stringify(row)}\n`);
  return row;
}
