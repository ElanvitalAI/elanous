import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { guestPostersWrite, POSTERS_FAILED, POSTER_STYLES, POSTERS_WAITS, postersWish, readPosters } from './guest-posters.js';

test('recognizes a single ten-poster drawing wish without taking unrelated work', () => {
  for (const text of ['고래 포스터 열 장 그려 줘', '봄 포스터 10장 만들어 주세요', POSTERS_WAITS]) expect([text, postersWish(text)]).toEqual([text, true]);
  for (const text of ['포스터 열 장 그려 줘', '차트 포스터 열 장 그려 줘', '메일 쓰고 고래 포스터 열 장 그려 줘', '고래 포스터 한 장 그려 줘']) expect([text, postersWish(text)]).toEqual([text, false]);
  expect(new Set(POSTER_STYLES).size).toBe(10);
});

test('a wall ends with the sheets it has, a silent worker is not waited for, and nothing is written after it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'posters-')), sheet = `yes\n고래\n${Array.from({ length: 6 }, (_, n) => `<rect x="${n * 9}" y="20" width="8" height="30" fill="#789A83"/>`).join('\n')}`;
  const draw = async (run: string, quick: number, gone?: AbortSignal) => { let n = 0, ended = 0; const done = await guestPostersWrite((_ask, _tell, signal) => n++ < quick ? Promise.resolve(sheet) : new Promise((_, no) => signal.addEventListener('abort', () => { ended += 1; no(new Error('ended')); })), undefined, gone, { sheet: 20, all: 60 })({ graphInput: { ask: '고래 포스터 열 장 그려 줘' }, runId: run, stateRoot: root } as never); return { done, ended, kept: readPosters(root, run).filter(Boolean).length }; };
  try {
    const six = await draw('six', 6), five = await draw('five', 5), back = new AbortController(); back.abort();
    expect([six.done.ok, six.ended, six.kept]).toEqual([true, 4, 6]); expect([five.done.ok, five.done.error, five.kept]).toEqual([false, POSTERS_FAILED, 0]);
    expect([(await draw('gone', 10, back.signal)).done.ok, readPosters(root, 'gone')]).toEqual([false, []]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
