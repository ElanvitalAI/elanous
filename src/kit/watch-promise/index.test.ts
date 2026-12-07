import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../../decisions/decision-ledger.js';
import { decisionTier } from '../../work-canvas/hitl.js';
import { createWatchPromise } from './index.js';
import { watchPromisePolicy } from './policy.js';

const now = new Date('2026-12-07T03:00:00Z');
const at = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
const request = {
  owner: 'reader',
  target: { url: 'https://delivery.invalid/' },
  condition: { kind: 'contains', text: 'Departed' } as const,
  every: 1,
  until: at(60),
};

test('record writes one row and returns the same id for duplicate target and condition', () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'watch-test-'));
  try {
    const watch = createWatchPromise({ stateDir, now: () => now });
    const first = watch.record(request);
    const path = join(stateDir, 'watch-promises', 'reader.jsonl');
    const original = readFileSync(path, 'utf8');
    expect(original.trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(original)).toEqual({
      id: first.id, owner: 'reader', target: { url: 'https://delivery.invalid/' },
      condition: { kind: 'contains', text: 'Departed' },
      every: 5, until: 1796616000000, nextAt: 1796612700000, status: 'active',
    });
    expect(watch.record({ ...request, every: 30 }).id).toBe(first.id);
    expect(readFileSync(path, 'utf8')).toBe(original);
    expect(first.message).toBe("I'll keep checking every 5 min and tell you when it changes.");
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('a durable card ref makes a retry converge after an ambiguous decision write', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'watch-test-'));
  try {
    const real = new DecisionLedger({ stateDir, resolveVersion: () => ({ released: null, dev: null, codename: null }) });
    const first = createWatchPromise({
      stateDir, now: () => now,
      ledger: { raiseOnce(input, ref) {
        real.raiseOnce(input, ref);
        throw new Error('lost the response after writing the card');
      } },
    });
    const { id } = first.record(request);
    expect(await first.patrolOnce(at(5), () => 'Departed')).toEqual({
      probed: 1, fired: 0, handoff: 0, expired: 0, cardErrors: 1, observations: [id],
    });
    const recovered = createWatchPromise({ stateDir, ledger: real });
    expect(await recovered.patrolOnce(at(6), () => { throw new Error('must not probe again'); })).toEqual({
      probed: 0, fired: 1, handoff: 0, expired: 0, cardErrors: 0, observations: [],
    });
    const cards = real.list({ status: 'all' });
    expect(cards.map(card => [card.title, decisionTier(card)])).toEqual([['Your watch condition was met', 'delegated']]);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('quiet hours suppress due probes but still close expired watches', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'watch-test-'));
  try {
    const evening = new Date('2026-12-07T12:55:00Z');
    const watch = createWatchPromise({ stateDir, now: () => evening });
    watch.record({ ...request, until: new Date('2026-12-07T13:30:00Z') });
    let probes = 0;
    const probe = () => { probes++; return 'Departed'; };
    expect((await watch.patrolOnce(new Date('2026-12-07T13:00:00Z'), probe)).probed).toBe(0);
    expect((await watch.patrolOnce(new Date('2026-12-07T13:30:00Z'), probe)).expired).toBe(1);
    expect(probes).toBe(0);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('the owner ledger retains distinct nonmatching observations up to the policy cap', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'watch-test-'));
  try {
    const { maxObservations, minEvery } = watchPromisePolicy();
    const watch = createWatchPromise({ stateDir, now: () => now });
    const { id } = watch.record({ ...request, until: at((maxObservations + 2) * minEvery) });
    for (let tick = 1; tick <= maxObservations + 1; tick++) {
      const result = await watch.patrolOnce(at(tick * minEvery), () => `Packed ${tick}`);
      expect(result).toMatchObject({ probed: 1, fired: 0 });
    }

    const observations = readFileSync(join(stateDir, 'watch-promises', 'reader.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line))
      .filter(row => row.type === 'observation');
    expect(observations).toEqual(Array.from({ length: maxObservations }, (_, index) => ({
      type: 'observation',
      id,
      at: at((index + 2) * minEvery).getTime(),
      matched: false,
      digest: expect.stringMatching(/^[a-f0-9]{12}$/),
    })));
    expect(new Set(observations.map((observation: { digest: string }) => observation.digest)).size).toBe(maxObservations);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

test('three misses and a match leave four owner ledger observations and one card', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'watch-test-'));
  try {
    const ledger = new DecisionLedger({ stateDir, resolveVersion: () => ({ released: null, dev: null, codename: null }) });
    const watch = createWatchPromise({ stateDir, now: () => now, ledger });
    const { id } = watch.record(request);
    const values = ['Packed 1', 'Packed 2', 'Packed 3', 'Departed'];
    for (const [index, value] of values.entries()) {
      const result = await watch.patrolOnce(at((index + 1) * 5), () => value);
      expect(result).toMatchObject({ probed: 1, fired: index === 3 ? 1 : 0 });
    }
    const rows = readFileSync(join(stateDir, 'watch-promises', 'reader.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    const observations = rows.filter(row => row.type === 'observation');
    expect(rows.filter(row => row.status === 'fired')).toHaveLength(1);
    expect(observations).toHaveLength(4);
    expect(observations.map(row => ({ type: row.type, id: row.id, matched: row.matched }))).toEqual([
      { type: 'observation', id, matched: false },
      { type: 'observation', id, matched: false },
      { type: 'observation', id, matched: false },
      { type: 'observation', id, matched: true },
    ]);
    expect(new Set(observations.map(row => row.at)).size).toBe(4);
    expect(new Set(observations.map(row => row.digest)).size).toBe(4);
    expect(ledger.list({ status: 'all' })).toHaveLength(1);
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});
