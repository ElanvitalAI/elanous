// BRAIN-CHOICE-READS-ITS-ROWS — each review starts one short process that picks a brain. On 12-23 that pick decoded the whole 125 MB
// resource ledger and judged every host ever seen (458): 1.4 s of CPU and 1.5 GB each time. It reads the brain rows and its own hosts now.
import { afterEach, expect, spyOn, test } from 'bun:test';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { livePlacementDeps } from '../../agent-substrate/review-placement.js';
import { tailBrainFacts, type BrainFact } from './ledger.js';
import { BrainDoor } from './live.js';

const NOW = Date.parse('2026-12-23T00:00:00Z');
const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
const root = mkdtempSync(join(tmpdir(), 'brain-rows-'));
const path = join(root, 'events.jsonl');
afterEach(() => rmSync(path, { force: true }));
process.once('exit', () => rmSync(root, { recursive: true, force: true }));

const fact = (host: string, min: number, more: Partial<BrainFact>): string =>
  JSON.stringify({ event: 'brain-observed', at: at(min), by: 'sim', host, provider: 'openai-codex', ...more }) + '\n';
const other = (note: string): string => JSON.stringify({ event: 'lease-heartbeat', at: at(1), note }) + '\n';
const door = () => new BrainDoor({ ledgerPath: path, now: () => NOW, gradeSteps: () => [], append: () => {},
  buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 100, pace: {}, routerUses: {}, routerRoutes: {} }) });

test('brain rows are found among other rows, across blocks and a row longer than a block', () => {
  writeFileSync(path, other('가'.repeat(100)) + fact('a', 9, { fact: 'signin', signedIn: true })
    + other('나'.repeat(3_000_000)) + fact('b', 8, { fact: 'ok' }) + other('quotes "brain-observed" only') + fact('c', 7, { fact: 'fail', class: 'quota', error: '한도 «가득»' }));
  const state = tailBrainFacts(path, null);
  expect([...state.book.values()].map(c => c.host)).toEqual(['a', 'b', 'c']);
  expect([...state.book.values()][2]!.failures[0]!.error).toBe('한도 «가득»');
});

test('a half-written last row waits for the next read, and only new rows are read then', () => {
  const late = fact('late', 5, { fact: 'ok' });
  writeFileSync(path, fact('a', 9, { fact: 'ok' }) + late.slice(0, 40));
  let state = tailBrainFacts(path, null);
  expect([...state.book.values()].map(c => c.host)).toEqual(['a']);
  appendFileSync(path, late.slice(40) + fact('a', 4, { fact: 'fail', class: 'timeout' }));
  state = tailBrainFacts(path, state);
  expect([...state.book.values()].map(c => [c.host, c.failures.length])).toEqual([['a', 1], ['late', 0]]);
});

test('one host asked alone gets the same rows and holds as in the whole table', () => {
  const kinds: Partial<BrainFact>[] = [{ fact: 'ok' }, { fact: 'fail', class: 'quota', resetAt: at(-60) }, { fact: 'fail', class: 'quota', account: 'team', resetAt: at(-60) },
    { fact: 'ok', account: 'team' }, { fact: 'fail', class: 'auth' }, { fact: 'fail', class: 'overload' }, { fact: 'fail', class: 'timeout' }, { fact: 'signin', signedIn: false }];
  writeFileSync(path, Array.from({ length: 240 }, (_, i) => fact(`host-${i % 12}`, 240 - i, kinds[(i * 5 + (i >> 3)) % kinds.length]!)).join(''));
  const whole = door().status();
  const held = whole.filter(r => r.hold);
  expect(held.length).toBeGreaterThan(5);
  expect(held.length).toBeLessThan(whole.length);
  const hosts = [...new Set(whole.map(r => r.host))];
  const d = door();
  expect(hosts.flatMap(host => d.status({ host }))).toEqual(whole);
});

test('a failure closed by a later answer holds nothing, one after it does', () => {
  writeFileSync(path, fact('a', 30, { fact: 'fail', class: 'quota', resetAt: at(-60) }) + fact('a', 20, { fact: 'ok' }));
  expect(door().status({ host: 'a' }).map(r => r.hold).filter(Boolean)).toEqual([]);
  appendFileSync(path, fact('a', 10, { fact: 'fail', class: 'quota', resetAt: at(-60) }));
  expect(door().status({ host: 'a' }).some(r => r.hold?.startsWith('quota'))).toBe(true);
});

test('a review asks for the hosts it could run on, once each, never for the whole table', () => {
  const asked = spyOn(BrainDoor.prototype, 'status').mockImplementation(() => []);
  try {
    const choose = livePlacementDeps(root, { loopRoute: 'review' }).brainChoices!();
    for (const host of ['aws9', 'aws8', 'aws9']) choose(host, 'terra');
    expect(asked.mock.calls).toEqual([[{ host: 'aws9' }], [{ host: 'aws8' }]]);
  } finally { asked.mockRestore(); }
});
