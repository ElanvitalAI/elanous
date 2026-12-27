import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

/**
 * What `readFileSync(path, 'utf8').split('\n').slice(-count)` gives, read from the end of the file.
 * 12-25: the guardian read a 651 MB event ledger whole, once per signal, every two minutes to see its last 2,000 rows, and took
 * 8 GB each time; the machine had 9 GB more in swap that evening.
 */
export function lastLines(path: string, count: number, step = 1 << 20): string[] {
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    for (let take = Math.min(size, step); ; take = Math.min(size, take * 2)) {
      const buf = Buffer.alloc(take);
      let got = 0;
      while (got < take) { const n = readSync(fd, buf, got, take - got, size - take + got); if (!n) break; got += n; }
      // The first line of a cut is a part of one, and the cut may split a letter: it is left out.
      const lines = buf.toString('utf8', take === size ? 0 : buf.indexOf(10) + 1, got).split('\n');
      if (take === size || (lines.length >= count && buf.includes(10))) return lines.slice(-count);
    }
  } finally { closeSync(fd); }
}
