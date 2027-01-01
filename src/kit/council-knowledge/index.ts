// COUNCIL-KNOWLEDGE-SUPPLY: what one council decision gets to read (내부 문서 `COUNCIL-KNOWLEDGE-SUPPLY`).
// Pure: rows in, one bounded bundle out. It reads no file and changes nothing. Each part can be switched off, so a replay can price it.

/** levers = does the order reach a body · outcomes = what the same order did before, and whether its reason to fail still stands · causes = why the waiting work waits ·
 *  wiki · docs · vector = text found by search. */
export const PARTS = ['levers', 'outcomes', 'causes', 'wiki', 'docs', 'vector'] as const;
export type Part = typeof PARTS[number];
export interface Row { readonly part: Part; readonly stage: string; readonly at: string; readonly source: string; readonly text: string; readonly blocks?: boolean }
export interface Bundle { readonly at: string; readonly items: readonly Row[]; readonly chars: number; readonly dropped: { readonly later: number; readonly unsourced: number; readonly size: number } }
export interface LeverRow { readonly lever: string; readonly at: string; readonly result: string; readonly why: string }
export interface StageIn { readonly id: string; readonly owner: string; readonly lever: string; readonly shown: number | null }
export interface Decision { readonly stage: string; readonly choice: 'act' | 'unknown' | 'none'; readonly lever?: string; readonly cause: string }

const HOUR = 3_600_000; // not-policy: unit conversion
/** Printed size of one row: the text with its source and time. */
export const line = (r: Row) => `[${r.part} · ${r.stage} · ${r.at} · ${r.source}] ${r.text}`;

/** One bundle for one decision time. A row from that moment or later, or without a source, never enters. Over the cap, whole rows are left out and counted:
 *  parts in PARTS order, and within a part one row per stage before any stage gets its second. */
export function buildBundle(rows: readonly Row[], o: { at: string; stages: readonly string[]; parts: readonly Part[]; maxChars: number }): Bundle {
  const now = Date.parse(o.at), wanted = rows.filter(r => o.parts.includes(r.part) && o.stages.includes(r.stage));
  const early = wanted.filter(r => Date.parse(r.at) < now); // an unreadable time compares false and stays out
  const known = early.filter(r => r.source.trim());
  const turn = new Map<Row, number>(), seen = new Map<string, number>();
  for (const r of [...known].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))) {
    const k = `${r.part}:${r.stage}`, n = seen.get(k) ?? 0;
    turn.set(r, n); seen.set(k, n + 1);
  }
  const order = [...known].sort((a, b) => PARTS.indexOf(a.part) - PARTS.indexOf(b.part) || turn.get(a)! - turn.get(b)! || o.stages.indexOf(a.stage) - o.stages.indexOf(b.stage));
  const items: Row[] = [];
  let chars = 0;
  for (const r of order) if (chars + line(r).length + 1 <= o.maxChars) { items.push(r); chars += line(r).length + 1; }
  return { at: o.at, items, chars, dropped: { later: wanted.length - early.length, unsourced: early.length - known.length, size: known.length - items.length } };
}

/** One number read at one time. `cause` marks the count of what the stage's order works on, so it tells whether a failure's reason still stands. */
export interface Reading { readonly at: string; readonly stage: string; readonly name: string; readonly value: number | null; readonly cause?: boolean }
/** The same sentence without the numbers, ids and times that change from call to call. */
export const plain = (why: string) => why.replace(/\b[0-9a-f]{7,}\b|\d{4}-\d\d-\d\dT[\d:.]+Z|\d+(\.\d+)?/g, '#').replace(/#(-#)+/g, '#').replace(/\s+/g, ' ').trim();

interface Pair { readonly name: string; readonly cause: boolean; readonly before: number; readonly now: number; readonly at: string }
/** Each reading of `stage` that has a value both up to `since` and between `since` and the decision. A reading missing on either side tells
 *  nothing, and one taken at the decision time or later is not read. */
export function readTwice(readings: readonly Reading[], stage: string, since: string, at: string): Pair[] {
  const own = readings.filter(r => r.stage === stage && r.value !== null && Date.parse(r.at) < Date.parse(at)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return [...new Set(own.map(r => r.name))].flatMap(name => {
    const same = own.filter(r => r.name === name), then = same.filter(r => Date.parse(r.at) <= Date.parse(since)).at(-1), last = same.at(-1)!;
    return then && last !== then ? [{ name, cause: last.cause === true && then.cause === true, before: then.value!, now: last.value!, at: last.at }] : [];
  });
}

/** The past of each stage's own lever in the last `hours`, one row a stage. It blocks only while the reason to fail
 *  still stands: the last `failures` answers failed with the same sentence, the count behind that reason was read before and after the last
 *  failure, and no reading of the stage moved `moved` times since. Without such a count the row informs and does not block. */
export function outcomeRows(stages: readonly StageIn[], answers: readonly LeverRow[], at: string, o: { hours: number; failures: number; moved: number }, readings: readonly Reading[]): Row[] {
  const now = Date.parse(at);
  return stages.flatMap(s => {
    const own = answers.filter(a => a.lever === s.lever && ['failed', 'pulled'].includes(a.result) && Date.parse(a.at) < now && Date.parse(a.at) >= now - o.hours * HOUR)
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const last = own.at(-1);
    if (!last) return [];
    let run = 0;
    while (run < own.length && own.at(-1 - run)!.result === 'failed' && plain(own.at(-1 - run)!.why) === plain(last.why)) run++;
    const failed = own.filter(a => a.result === 'failed').length, pairs = run ? readTwice(readings, s.id, last.at, at) : [];
    const moved = pairs.filter(p => (Math.max(p.before, p.now) + 1) / (Math.min(p.before, p.now) + 1) >= o.moved), seen = pairs.some(p => p.cause);
    // the row is as new as the newest thing it was written from
    const newest = [last.at, ...pairs.map(p => p.at)].reduce((a, b) => Date.parse(b) > Date.parse(a) ? b : a);
    return [{ part: 'outcomes' as const, stage: s.id, at: newest, source: `elan/rx-levers/${s.owner}.jsonl`, blocks: run >= o.failures && seen && !moved.length,
      text: `${s.lever} in the last ${o.hours} h: ${failed} failed, ${own.length - failed} ran; the last ${run} in a row failed for one reason. Last answer: ${last.result}, ${last.why}.${moved.length ? ` Changed since: ${moved.map(p => `${p.name} ${p.before} → ${p.now}`).join(', ')}.` : run && !seen ? ' Nothing records whether that reason still stands.' : ''}` }];
  });
}

/** Counts of the sentences a ledger wrote in the last `hours`. */
export function reasons(events: readonly { at: string; why: string }[], at: string, hours: number): Record<string, number> {
  const now = Date.parse(at), out: Record<string, number> = {};
  for (const e of events) { const t = Date.parse(e.at); if (t < now && t >= now - hours * HOUR) out[plain(e.why)] = (out[plain(e.why)] ?? 0) + 1; }
  return out;
}
/** The «why it waits» row of a stage, written from counts alone: total, then the largest reasons. No count, no row. */
export function causeRow(stage: string, source: string, at: string, what: string, counts: Readonly<Record<string, number>>, top: number): Row[] {
  const all = Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])), n = all.reduce((x, [, c]) => x + c, 0);
  return n ? [{ part: 'causes', stage, at, source, text: `${what}: ${n}. ${all.slice(0, top).map(([w, c]) => `${c} «${w.slice(0, 110)}»`).join(', ')}.` }] : [];
}

export interface WaitEvent { readonly at: string; readonly event: string; readonly pr?: number; readonly why?: string }
/** What each waiting PR waits for at `at`, from the landing ledger: its last park reason in `hours`, unless it left the park since. */
export function waitingFor(events: readonly WaitEvent[], at: string, hours: number, name: (why: string) => string): Record<string, number> {
  const now = Date.parse(at), last = new Map<number, string>(), out: Record<string, number> = {};
  for (const e of [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    const t = Date.parse(e.at);
    if (e.pr === undefined || !(t < now && t >= now - hours * HOUR)) continue;
    if (['train.parked', 'train.park-renew'].includes(e.event)) last.set(e.pr, name(e.why ?? ''));
    else if (['train.unpark', 'train.unpark-drop', 'train.queue-drop', 'train.stale-evict', 'train.landed', 'train.take'].includes(e.event)) last.delete(e.pr);
  }
  for (const why of last.values()) out[why] = (out[why] ?? 0) + 1;
  return out;
}

/** The rule the replay runs on a bundle: no number → unknown · a row that blocks the order → none · else today's rule, the stage's own lever. */
export function decide(stages: readonly StageIn[], b: Bundle): Decision[] {
  return stages.map(s => {
    if (s.shown === null) return { stage: s.id, choice: 'unknown', cause: 'not measured' };
    const no = b.items.find(r => r.stage === s.id && r.blocks);
    return no ? { stage: s.id, choice: 'none', cause: no.text } : { stage: s.id, choice: 'act', lever: s.lever, cause: 'red' };
  });
}
