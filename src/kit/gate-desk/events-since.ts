import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

/**
 * The end of an append-only event file, back to the first row stamped an hour before `sinceMs`. Rows are not in the order of their stamps:
 * several processes append, and a pass stamps its rows with the time it began. The hour is what a late row may lag: every writer stamps in
 * the process that appends, and a desk pass is killed at 120 s (graphs/triggers/recipes.yaml gate-desk-dispatch, gate-desk-agent-tick
 * timeout_ms). Measured 12-23 over the live file, 606,512 rows: the latest one lagged 614 s.
 * 12-23: every desk pass read and parsed all 276 MB of it twice to see the last few minutes.
 * 12-29: 97 % of the end were `placement` rows, 64 MB for an hour, which each of a pass's readers decoded, split and parsed to skip them: a pass went to 2 GB.
 * `without` names a kind of row its reader never looks at: such a row stays bytes. It must be whole and written by the desk; a torn one is handed over.
 */
export function eventsSince(path: string, sinceMs: number, step = 1 << 20, without?: string): string {
  const settled = sinceMs - 3_600_000; // 출처: src/kit/gate-desk/events-since.ts — an hour, far over the longest pass
  const fd = openSync(path, 'r'), parts: string[] = [];
  try {
    // From the end, piece by piece. `rest` is the beginning of the row that the piece before (nearer the end) cut in two.
    let start = fstatSync(fd).size, rest: Buffer = Buffer.alloc(0); // the size of the opened file: the name may already belong to the next one
    for (let take = step; start > 0; take = Math.min(take * 2, step * 8)) {
      const end = start; start = Math.max(0, end - take);
      const piece = Buffer.allocUnsafe(end - start);
      let got = 0;
      while (got < piece.length) { const n = readSync(fd, piece, got, piece.length - got, start + got); if (!n) break; got += n; }
      const buf = Buffer.concat([piece.subarray(0, got), rest]);
      const cut = start ? buf.indexOf(10) + 1 : 0; // the first row of a cut is a part of one, and the cut may split a letter
      if (start && !cut) { rest = buf; continue; } // one row longer than the cut
      rest = buf.subarray(0, cut);
      parts.push(textOf(buf, cut, without));
      try { if (start && Date.parse((JSON.parse(buf.toString('utf8', cut, buf.indexOf(10, cut))) as { at: string }).at) < settled) break; } catch { /* a torn row says nothing: read further back */ }
    }
    return parts.reverse().join('');
  } finally { closeSync(fd); }
}

/** The rows from `from` on as text, without the whole rows of the kind `without`. */
function textOf(buf: Buffer, from: number, without?: string): string {
  if (!without) return buf.toString('utf8', from);
  const kept: string[] = [], head = `","ev":"${without}",`;
  let since = from;
  for (let at = from; at < buf.length;) {
    const nl = buf.indexOf(10, at), end = nl < 0 ? buf.length : nl, next = buf.indexOf('{"schema":', at + 1);
    const start = buf.toString('latin1', at, Math.min(end, at + 60 + head.length)); // `{"schema":1,"at":"<24 letters>` and the kind
    // Two rows torn into one line, or a row without its end, may hide another kind.
    if (start.startsWith('{"schema":') && start.indexOf(head) === start.indexOf('"', start.indexOf('"at":"') + 6) && start.includes(head) && buf[end - 1] === 125 && (next < 0 || next > end)) {
      if (since < at) kept.push(buf.toString('utf8', since, at));
      since = end + 1;
    }
    at = end + 1;
  }
  if (since < buf.length) kept.push(buf.toString('utf8', since));
  return kept.join('');
}
