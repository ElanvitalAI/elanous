import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sharedAcpUsage } from './shared-acp-usage.js';

// 출처: #56855 USAGE-ANSWER-SHARED — one minute of the scene's clock
const MIN = 60_000;
async function world(run: (w: { ask: (read: () => Promise<number>, who?: string) => Promise<{ at: number; value: number }>; clock: { now: number }; claim: string }) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'acp-usage-')), clock = { now: 1_797_000_000_000 };
  try {
    await run({ clock, claim: join(root, 'status', 'acp-usage-agy.json.reading'),
      ask: (read, who = 'agy') => sharedAcpUsage(who, read, { stateRoot: root, shareMs: 10 * MIN, failMs: 2 * MIN, claimMs: 2 * MIN, now: () => clock.now, sleep: () => Bun.sleep(5) }) });
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('ten callers at once start one read, and later ones share it for ten minutes with its own time', () => world(async ({ ask, clock }) => {
  let reads = 0; const read = async (): Promise<number> => { reads++; await Bun.sleep(30); return reads; };
  const first = clock.now;
  expect((await Promise.all(Array.from({ length: 10 }, () => ask(read)))).map(r => r.value)).toEqual(Array(10).fill(1));
  clock.now += 9 * MIN;
  expect(await ask(read)).toEqual({ at: first, value: 1 });
  expect((await ask(read, 'claude')).value).toBe(2); // another subscription has its own answer
  clock.now += 2 * MIN;
  expect((await ask(read)).value).toBe(3);
  clock.now -= 60 * MIN; // the clock was set back: a stamp from the future is not fresh
  expect((await ask(read)).value).toBe(4);
}));

test('while one reads anew, the others take the last answer and do not wait', () => world(async ({ ask, clock }) => {
  await ask(async () => 1);
  clock.now += 11 * MIN;
  let done!: () => void; const slow = ask(() => new Promise<number>(r => { done = () => r(2); }));
  await Bun.sleep(5);
  expect((await ask(async () => 9)).value).toBe(1);
  done();
  expect((await slow).value).toBe(2);
}));

test('a failed read is told to all for two minutes, then tried again, and never shown as the old success', () => world(async ({ ask, clock, claim }) => {
  await ask(async () => 1);
  clock.now += 11 * MIN;
  let tries = 0; const bad = async (): Promise<number> => { tries++; throw new Error('not signed in'); };
  await expect(ask(bad)).rejects.toThrow('not signed in');
  await expect(ask(bad)).rejects.toThrow('not signed in');
  expect(tries).toBe(1);
  expect(existsSync(claim)).toBe(false);
  clock.now += 3 * MIN;
  expect((await ask(async () => 5)).value).toBe(5);
}));

test('a reader that died leaves no lock behind for good', () => world(async ({ ask, claim }) => {
  mkdirSync(claim, { recursive: true });
  const old = new Date(Date.now() - 5 * MIN); utimesSync(claim, old, old);
  expect((await ask(async () => 7)).value).toBe(7);
}));
