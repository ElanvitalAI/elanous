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
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, lstatSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const ROOM_MESSAGE_TOPIC = 'surface.room.message';

export type EventScalar = string | number | boolean;
export interface TriggerEventRow { id: string; at: string; topic: string; [field: string]: EventScalar }

/** `{stateRoot}/loops/trigger-events.jsonl` — what a trigger names as `event: { ledger: '{stateRoot}/loops/trigger-events.jsonl', match: { topic: … } }`. */
export const TRIGGER_EVENT_LEDGER = '{stateRoot}/loops/trigger-events.jsonl';
export const triggerEventLedgerPath = (stateRoot: string): string => join(stateRoot, 'loops', 'trigger-events.jsonl');

const TOPIC = /^[a-z][\w.:-]{0,79}$/u;

/** Append one event row (O_APPEND — concurrent producers never interleave a line). Throws on a bad topic or a reserved field. */
export function appendTriggerEvent(ledger: string, topic: string, fields: Record<string, EventScalar>, now = new Date(), eventId: string = randomUUID()): TriggerEventRow {
  if (!TOPIC.test(topic)) throw new Error(`event topic must match ${TOPIC.source}: ${topic}`);
  for (const k of Object.keys(fields)) if (k === 'id' || k === 'at' || k === 'topic') throw new Error(`event field ${k} is reserved`);
  if (topic === 'rail.now') {
    const missing = ['why', 'actor'].filter(k => typeof fields[k] !== 'string' || !fields[k].trim());
    if (missing.length) {
      const caller = [fields.caller, fields.actor, process.env.ELANOUS_ACTOR, process.env.ELANOUS_TRACK]
        .find(v => typeof v === 'string' && v.trim()) ?? 'loop trigger emit';
      const refusal = { topic: 'rail-emit-unlabeled', caller, missing: missing.join(',') };
      appendTriggerEvent(ledger, refusal.topic, { caller, missing: refusal.missing }, now);
      throw new Error(`${refusal.topic}: ${caller} missing ${refusal.missing}`);
    }
  }
  const row: TriggerEventRow = { ...fields, id: eventId, at: now.toISOString(), topic };
  mkdirSync(dirname(ledger), { recursive: true });
  appendFileSync(ledger, `${JSON.stringify(row)}\n`);
  return row;
}

/** Poll only matching regular files. A failed scan leaves the registry's previous snapshot available for retry. */
export function triggerFolderSnapshot(path: string, pattern: string): string {
  const hash = createHash('sha256');
  const root = realpathSync(path);
  const rootStat = statSync(root, { bigint: true });
  if (!rootStat.isDirectory()) throw new Error(`folder-changed path is not a directory: ${path}`);
  const underRoot = (file: string) => {
    const local = relative(root, file);
    return !isAbsolute(local) && local !== '..' && !local.startsWith(`..${sep}`);
  };
  const files = [...new Bun.Glob(pattern).scanSync({ cwd: root, dot: true, followSymlinks: false })].sort();
  for (const file of files) {
    const fullPath = resolve(root, file);
    if (!underRoot(fullPath)) continue;
    const stat = lstatSync(fullPath, { bigint: true });
    if (stat.isFile() && underRoot(realpathSync(fullPath))) hash.update(JSON.stringify([relative(root, fullPath), String(stat.ino), String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs)]));
  }
  const scannedRoot = statSync(path, { bigint: true });
  if (scannedRoot.dev !== rootStat.dev || scannedRoot.ino !== rootStat.ino) {
    throw new Error(`folder-changed path changed during scan: ${path}`);
  }
  return hash.digest('hex');
}
