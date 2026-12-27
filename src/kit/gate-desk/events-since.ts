import { closeSync, openSync, readSync, statSync } from 'node:fs';

/**
 * The end of an append-only event file, back to the first row stamped an hour before `sinceMs`. Rows are not in the order of their stamps:
 * several processes append, and a pass stamps its rows with the time it began. The hour is what a late row may lag: every writer stamps in
 * the process that appends, and a desk pass is killed at 120 s (graphs/triggers/recipes.yaml gate-desk-dispatch, gate-desk-agent-tick
 * timeout_ms). Measured 12-23 over the live file, 606,512 rows: the latest one lagged 614 s.
 * 12-23: every desk pass read and parsed all 276 MB of it twice to see the last few minutes.
 */
export function eventsSince(path: string, sinceMs: number, step = 1 << 20): string {
  const settled = sinceMs - 3_600_000; // 출처: src/kit/gate-desk/events-since.ts — an hour, far over the longest pass
  const fd = openSync(path, 'r');
  try {
    const size = statSync(path).size;
    for (let take = Math.min(size, step); ; take = Math.min(size, take * 2)) {
      const buf = Buffer.alloc(take);
      let got = 0;
      while (got < take) { const n = readSync(fd, buf, got, take - got, size - take + got); if (!n) break; got += n; }
      const cut = take === size ? 0 : buf.indexOf(10) + 1; // the first row of a cut is a part of one, and the cut may split a letter
      const text = buf.toString('utf8', cut, got);
      if (take === size) return text;
      if (!cut) continue; // one row longer than the cut
      try { if (Date.parse((JSON.parse(text.slice(0, text.indexOf('\n'))) as { at: string }).at) < settled) return text; } catch { /* a torn row says nothing: read further back */ }
    }
  } finally { closeSync(fd); }
}
