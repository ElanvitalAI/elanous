import { expect, test } from 'bun:test';
import { measureFiles, type GroupRun } from './night-piece.js';

const files = Array.from({ length: 50 }, (_, i) => `src/f${i}.test.ts`);
const min = 60_000;
/** A piece whose clock moves only by what its runs take: half a minute a file, the whole limit for one that never ends. */
function piece(bad: { fails?: string[]; once?: string[]; hangs?: string[]; dies?: string[] }, minutes = 80) {
  let now = 0; const runs: string[][] = [], seen = new Set<string>();
  const run = async (list: readonly string[], limitMs: number): Promise<GroupRun> => {
    runs.push([...list]);
    const hang = list.find(f => bad.hangs?.includes(f)), time = list.length * min / 2;
    if (hang || time > limitMs) { now += limitMs; return { ran: 0, failing: [], cut: 'ended before its result', late: true, ...(hang ? { last: hang } : {}) }; }
    now += time;
    if (list.some(f => bad.dies?.includes(f))) return { ran: 0, failing: [], cut: 'killed' };
    const failing = list.filter(f => bad.fails?.includes(f) || (bad.once?.includes(f) && !seen.has(f))).map(f => `${f} > works`);
    list.forEach(f => seen.add(f));
    return { ran: list.length, failing };
  };
  return { runs, said: () => measureFiles(files, run, { minutes, fileMinutes: 10, group: 20, now: () => now }) };
}

test('a test counts when it fails twice', async () => {
  const p = piece({ fails: [files[3]!], once: [files[4]!] });
  expect(await p.said()).toEqual({ ran: 50, failing: [`${files[3]} > works`], left: [] });
  expect(p.runs.at(-1)).toEqual([files[3]!, files[4]!]);
});

test('a file that never ends is a failing test of its own and costs the others nothing', async () => {
  const p = piece({ hangs: [files[5]!], fails: [files[6]!] });
  expect(await p.said()).toEqual({ ran: 50, failing: [`${files[6]} > works`, `${files[5]} > does not end in 10 minutes`], left: [] });
  expect(p.runs.filter(r => r.includes(files[5]!)).map(r => r.length)).toEqual([20, 1]);
});

test('a file that takes its process down is found, and the others are still measured', async () => {
  const p = piece({ dies: [files[33]!] });
  expect(await p.said()).toEqual({ ran: 50, failing: [`${files[33]} > takes its test process down`], left: [] });
});

test('what there was no time for is named and is no failure', async () => {
  const p = piece({ fails: [files[1]!] }, 15); const said = await p.said();
  expect(said.failing).toEqual([]); expect(said.left).toEqual([...files.slice(20), files[1]!]); // f1 failed once and could not be asked again
});
