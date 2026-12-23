// kit/tick-clock/ask — one question of an observation, with its own deadline (CEO 2026-12-23 19:45: «hold nothing while you wait»).
//
// S: an organ's tick asks several slow things (screens, hand lists, ledgers) and decides from the answers. C: they were asked one after the
// other with no deadline each; a late one used up the tick, and the tick ended without acting (RUN-DOCTOR 12-23: 108 of 116 ticks).
// Q: how does a tick decide when one answer is late? A: the questions run side by side. A late one is answered by its last value, which
// carries its time; when that is too old, the answer is «not measured», never zero.
// 세 얼굴: 관측 = the notes (`late` in last-tick.json) / 판단 근거 = loop-tick-budget.yaml last_answer_max_min /
//          수복과 인계 = the next tick asks again · what deletes, stops or costs money must read anew before it acts.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tickRead } from './index.js';

export interface Answer<T> { readonly value: T | null; /** when the value was read · null = not measured */ readonly at: string | null; readonly late: boolean }
export type Ask = <T>(name: string, read: () => Promise<T | null> | T | null, capMs?: number) => Promise<Answer<T>>;

export function createAsker(dir: string, now: Date, maxAgeMs: number): { readonly ask: Ask; readonly late: string[] } {
  const late: string[] = [];
  const ask: Ask = async <T>(name: string, read: () => Promise<T | null> | T | null, capMs = Infinity): Promise<Answer<T>> => {
    const file = join(dir, `${name}.json`);
    let why = 'no answer';
    try {
      const value = await tickRead(capMs, read);
      if (value !== null && value !== undefined) {
        try {
          mkdirSync(dir, { recursive: true });
          writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify({ at: now.toISOString(), value }), { mode: 0o600 });
          renameSync(`${file}.${process.pid}.tmp`, file);
        } catch { /* the answer itself still counts */ }
        return { value, at: now.toISOString(), late: false };
      }
    } catch (e) { why = (e instanceof Error ? e.message : String(e)).slice(0, 120); }
    try {
      const last = JSON.parse(readFileSync(file, 'utf8')) as { at: string; value: T };
      const age = now.getTime() - Date.parse(last.at);
      if (age >= 0 && age <= maxAgeMs) {
        late.push(`${name}: ${why}, used the answer of ${last.at}`);
        return { value: last.value, at: last.at, late: true };
      }
    } catch { /* never answered yet */ }
    late.push(`${name}: ${why}, not measured`);
    return { value: null, at: null, late: true };
  };
  return { ask, late };
}
