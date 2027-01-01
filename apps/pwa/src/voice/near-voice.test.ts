import { expect, test } from 'bun:test';
import { levelOf, nearVoice } from './near-voice';

const tone = (db: number, frames: number): Uint8Array[] => Array.from({ length: frames }, () => {
  const pcm = new Int16Array(320);
  const size = Math.SQRT2 * 10 ** (db / 20) * 32767;
  for (let at = 0; at < pcm.length; at += 1) pcm[at] = Math.round(size * Math.sin((at * 2 * Math.PI) / 40));
  return new Uint8Array(pcm.buffer);
});
function through(frames: Uint8Array[]): number[] {
  const out: number[] = [];
  const near = nearVoice((pcm) => { out.push(Math.round(levelOf(pcm))); });
  for (const one of frames) near.push(one);
  near.end();
  expect(out.length).toBe(frames.length); // the last word before the stop is given out too
  return out;
}

test('a talker two steps away is made quiet once the near voice was heard, the near voice is untouched', () => {
  const out = through([...tone(-20, 60), ...tone(-40, 60), ...tone(-20, 40)]);
  expect(out.slice(0, 60).every((db) => db === -20)).toBe(true);
  expect(out[62]).toBe(-40); // the soft end of a word stays
  expect(out.slice(80, 110).every((db) => db < -65)).toBe(true);
  expect(out.slice(112, 120).every((db) => db === -40)).toBe(true); // and its start: opened a little before the voice
  expect(out.slice(121).every((db) => db === -20)).toBe(true);
});

test('soft sounds of the same voice pass, and a knock does not take its place', () => {
  expect(through([...tone(-20, 60), ...tone(-32, 60), ...tone(-20, 20)]).every((db) => db >= -32)).toBe(true);
  expect(through([...tone(-20, 60), ...tone(-2, 3), ...tone(-22, 60)]).slice(63).every((db) => db === -22)).toBe(true);
});
