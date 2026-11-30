import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareSimWorldApproval } from './expect-approve.js';
import { runSimWorlds } from './kernel.js';
import type { SimWorldSummary } from './types.js';

test('review does not write; approval writes valid expectations for both engines', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'approve-')), 'expect.json');
  const original = JSON.stringify({ schema: 1, entries: {} });
  writeFileSync(file, original);
  const summary = { events: [], scenarios: ['legacy', 'graph'].map(engine => ({ world: 'memory', scenario: 'M01', engine, actual: 'pass', verdict: 'pass' })) } as unknown as SimWorldSummary;
  const proposal = prepareSimWorldApproval(file, summary);
  expect(readFileSync(file, 'utf8')).toBe(original);
  expect(proposal.diff).toContain('memory/M01@graph');
  proposal.commit();
  const entries = JSON.parse(readFileSync(file, 'utf8')).entries;
  expect(entries['memory/M01@legacy'].expect).toBe('green');
  expect(entries['memory/M01@graph'].expect).toBe('green');
});

test('seed 5: approve first run then both engines pass on rerun', async () => {
  const root = mkdtempSync(join(tmpdir(), 'approve-world-'));
  const file = join(root, 'sim-world-expect.json');
  writeFileSync(file, JSON.stringify({ schema: 1, entries: {} }));
  writeFileSync(join(root, 'sim-world-memory.yaml'), 'schema: 1\nworld: memory\nscenarios:\n  - { id: K01, module: src/ux-sim/sim-world/example-scenarios.ts }\n');
  const run = (runId: string) => runSimWorlds({ worldId: 'memory', seed: 5, engine: 'both', only: 'K01',
    expectBaseFile: null, stateRoot: root, runId, packRoot: root, isolate: 'inline' });
  const first = await run('before');
  expect(first.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'unlisted'], ['graph', 'unlisted']]);
  const proposal = prepareSimWorldApproval(file, first);
  expect(proposal.diff).toContain('memory/K01@graph');
  proposal.commit();
  const second = await run('after');
  expect(second.scenarios.map(row => [row.engine, row.verdict])).toEqual([['legacy', 'pass'], ['graph', 'pass']]);
  expect(second.ok).toBe(true);
});

test('approval refuses to overwrite a change after review', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'approve-')), 'expect.json');
  writeFileSync(file, JSON.stringify({ schema: 1, entries: {} }));
  const summary = { events: [], scenarios: [{ world: 'memory', scenario: 'M01', engine: 'legacy', actual: 'pass', verdict: 'pass' }] } as unknown as SimWorldSummary;
  const proposal = prepareSimWorldApproval(file, summary);
  writeFileSync(file, 'changed');
  expect(() => proposal.commit()).toThrow('changed since review');
  expect(readFileSync(file, 'utf8')).toBe('changed');
});
