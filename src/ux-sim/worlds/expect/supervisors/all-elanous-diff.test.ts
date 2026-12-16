import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../../simkit/run.js';
import { checkEvents, fixtureEvents } from '../../../sim-world/expect/all-elanous-diff.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('actual three-arm seven-measure scene runs across seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'all-elanous-diff-sim-2-'));
  dirs.push(parent);
  const result = await runSimKit({
    ref: 'expect/ALL-ELANOUS-DIFF', seeds: [1, 2, 3], isolate: 'inline',
    isolationDeps: { lockParent: parent, portFree: async () => true },
    parent, publish: () => null, sourceHead: null,
  });

  expect(result.receipt.scenes).toEqual(['ALL-ELANOUS-DIFF']);
  expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
  expect(result.receipt.verdict).toBe('green');
});

test('scene rejects mutations to each event-derived measure and a missing arm', () => {
  const events = fixtureEvents(1);
  expect(checkEvents(events).ok).toBe(true);
  const mutations = [
    events.map(e => e.arm === 'all-elanous' && e.kind === 'needs-you' ? { ...e, correct: false } : e),
    events.map(e => e.arm === 'all-elanous' && e.kind === 'progress-event' ? { ...e, t: e.t + 5 } : e),
    [...events, { arm: 'all-elanous' as const, goal: 'same-goal', kind: 'redo' as const, t: 1091 }],
    events.map(e => e.arm === 'all-elanous' && e.kind === 'state-change' ? { ...e, t: e.t + 5 } : e),
    events.filter(e => !(e.arm === 'all-elanous' && e.kind === 'lesson-learned')),
    events.map(e => e.arm === 'mixed' && e.kind === 'cost-event' ? { ...e, amount: 99 } : e),
    events.map(e => e.arm === 'all-elanous' && e.kind === 'turn-end' && e.t === 1110 ? { ...e, t: e.t + 5 } : e),
    events.filter(e => e.arm !== 'external-only'),
  ];
  for (const mutated of mutations) expect(checkEvents(mutated).ok).toBe(false);
});
