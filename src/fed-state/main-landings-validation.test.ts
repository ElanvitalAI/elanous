import { expect, test } from 'bun:test';
import { mainCommits } from './main-landings.js';

const start = new Date('2026-12-24T04:00:00Z');
const end = new Date('2026-12-24T06:00:00Z');
const row = (sha: string) => `2026-12-24T05:00:00Z\0${sha}\0change\0\0`;
const run = (stdout: string, status: number | null = 0) => () => ({ status, stdout });

test('main landing observations reject malformed and duplicate commit identities', () => {
  expect(mainCommits(start, end, run(row('unknown')))).toBeNull();
  expect(mainCommits(start, end, run(row('a'.repeat(40)) + row('a'.repeat(40))))).toBeNull();
  expect(mainCommits(start, end, run(row('a'.repeat(40))))).toHaveLength(1);
  expect(mainCommits(start, end, run('', 1))).toBeNull();
  expect(mainCommits(start, end, run('broken'))).toBeNull();
  expect(mainCommits(start, end, run(''))).toEqual([]);
});
