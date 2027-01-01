import { expect, test } from 'bun:test';
import { lookedAt, carryOnce, type CarryBook, type CarryPorts } from './carry.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('an unreadable captain end is not a completed chunk', () => {
  for (const text of ['END ', 'END {', 'END {}', 'END {"batch":"x","done":0,"stopped":"unknown"', 'END null']) {
    expect(lookedAt({ status: 0, stdout: text })).toBeNull();
  }
  expect(lookedAt({ status: null, stdout: 'END {"batch":"x","done":0,"stopped":null}' })).toBeNull();
  expect(lookedAt({ status: 1, stdout: 'END {}' })).toBeNull();
  expect(lookedAt({ status: 0, stdout: 'END {"batch":"x","done":0,"stopped":"unknown"}' })).toBeNull();
  expect(lookedAt({ status: 0, stdout: 'END {"batch":"x","done":-1,"stopped":null}' })).toBeNull();
  expect(lookedAt({ status: 0, stdout: 'NOW 123' })?.ended).toBe(false);
  const end = JSON.parse('{"batch":"x","done":0,"answered":0,"agreed":0,"said":0,"stuck":0,"stopped":"lease-lost","branch":null,"head":null,"minutes":0,"main":null,"already":[],"own":[],"agreedBy":[],"read":[],"left":[]}') as Record<string, unknown>;
  expect(lookedAt({ status: 0, stdout: `END ${JSON.stringify(end)}` })?.cut).toBe(true);
  for (const missing of ['head', 'own', 'minutes', 'stuck']) {
    const partial: Record<string, unknown> = { ...end }; delete partial[missing];
    expect(lookedAt({ status: 0, stdout: `END ${JSON.stringify(partial)}` })).toBeNull();
  }
  expect(lookedAt({ status: 0, stdout: `END ${JSON.stringify(end)}\nEND ${JSON.stringify(end)}` })).toBeNull();
  expect(lookedAt({ status: 0, stdout: `END ${JSON.stringify(end)}\nEND {` })).toBeNull();
});

test('captain report rejects malformed rows and retains every valid field', () => {
  const report = { batch: 'x', done: 1, answered: 2, agreed: 3, said: 4, stuck: 5, stopped: null,
    branch: 'grid/x', head: 'a'.repeat(40), minutes: 1.5, main: 'b'.repeat(40),
    already: [{ envelope: 'a', do: 'one', why: 'exists' }],
    own: [{ envelope: 'b', pr: 12, branch: 'branch', from: 'c', head: 'd', seen: true }],
    agreedBy: [{ envelope: 'c', do: 'two', head: null, why: 'yes', reader: ['reader'], models: ['model'], sameCompany: false }],
    read: [{ envelope: 'd', do: 'three', head: null, why: 'read' }],
    left: [{ envelope: 'e', do: 'four', why: 'later', files: ['file'] }],
    elans: [{ role: 'reviewer', name: 'one', batch: 'batch', done: 0, agreed: 1, stuck: 2, head: null }] };
  const parse = (end: unknown) => lookedAt({ status: 0, stdout: `ENDED\nEND ${Buffer.from(JSON.stringify(end)).toString('base64')}` });
  expect(parse(report)?.end).toEqual(report);
  for (const [key, bad] of Object.entries({ already: [{}], own: [{ envelope: 'b' }], agreedBy: [{ envelope: 'c' }], read: [null], left: ['bad'], elans: [{}] })) {
    expect(parse({ ...report, [key]: bad })).toBeNull();
  }
  for (const key of Object.keys(report).filter(k => k !== 'elans')) {
    const partial: Record<string, unknown> = { ...report }; delete partial[key];
    expect(parse(partial)).toBeNull();
  }
});

test('HQ saves the complete report before releasing seats and refuses a malformed report', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-end-'));
  try {
    const report = { batch: 'b', done: 1, answered: 1, agreed: 0, said: 0, stuck: 0, stopped: null,
      branch: null, head: null, minutes: 1, main: null, already: [], own: [], agreedBy: [], read: [],
      left: [{ envelope: 'one', do: 'work', why: 'later', files: ['one.ts'] }] };
    const book = { batch: 'b', captain: 'c', at: 'host', dir: 'chunk', until: 1000, want: 0,
      chunk: { batch: 'b', captain: 'c', base: 'a'.repeat(40), places: 1, tries: 1, envelopes: [] }, seats: [], running: {}, done: [] } as CarryBook;
    let input: unknown = { ...report, left: [{}] }, saved: unknown, releases = 0, savedBeforeRelease = false;
    const p = { root, now: () => 1, look: () => lookedAt({ status: 0, stdout: `ENDED\nEND ${Buffer.from(JSON.stringify(input)).toString('base64')}` }),
      put: () => true, working: () => {}, save: (b: CarryBook) => { saved = JSON.parse(JSON.stringify(b.end ?? null)); },
      back: async () => { releases++; savedBeforeRelease = JSON.stringify(saved) === JSON.stringify(report); } } as unknown as CarryPorts;
    await carryOnce(book, p);
    expect(book.over).toBeUndefined();
    expect(releases).toBe(0);
    input = report;
    await carryOnce(book, p);
    expect(saved).toEqual(report);
    expect(savedBeforeRelease).toBe(true);
    expect(book.over).toBe('the captain has ended');
    await carryOnce(book, p);
    expect(releases).toBe(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
