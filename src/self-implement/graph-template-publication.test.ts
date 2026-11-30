import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { publishGraphTemplate, recoverGraphPublications, rollbackPublishedGraphTemplate } from './graph-template-publication.js';
import { graphRunCap, nodeEffectiveCap, type CapLevel } from '../graph-runner/cap-inherit.js';
import { lowerGraphV2 } from '../graph-v2/lower.js';

const source = readFileSync(new URL('../../graphs/research-loop.yaml', import.meta.url), 'utf8');
const candidate = source.replace('version: 5', 'version: 6');
const evidence = { kpi: 1, replay: true, backtest: true, runIds: ['run-1'] };
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'graph-publication-'));
  const path = join(root, 'template.yaml'); writeFileSync(path, source);
  return { root, path };
}
test('L3 publishes validated version and rolls back with journal', () => {
  const { root, path } = fixture();
  for (const effectiveCap of [0, 1, 2]) expect(() => publishGraphTemplate({ root, path, candidateSource: candidate, reason: 'test', evidence, effectiveCap })).toThrow('L3');
  const promotion = publishGraphTemplate({ root, path, candidateSource: candidate, reason: 'test', evidence, effectiveCap: 3 });
  expect(readFileSync(path, 'utf8')).toBe(candidate);
  rollbackPublishedGraphTemplate({ root, path, promotion, evidence, effectiveCap: 3 });
  expect(readFileSync(path, 'utf8')).toBe(source);
  const events = readFileSync(join(root, 'graph-supervisors/actions.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(events.map(e => e.phase)).toEqual(['intent', 'committed', 'intent', 'committed']);
  expect(events[0].evidence).toEqual(evidence);
});
test('recovers journal failure after publication and rejects a stale rollback', () => {
  const { root, path } = fixture();
  expect(() => publishGraphTemplate({ root, path, candidateSource: candidate, reason: 'test', evidence, effectiveCap: 3, injectAfterPublication: () => { throw new Error('injected ledger failure'); } })).toThrow('injected ledger failure');
  expect(readFileSync(path, 'utf8')).toBe(candidate);
  recoverGraphPublications(root); recoverGraphPublications(root);
  const events = readFileSync(join(root, 'graph-supervisors/actions.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(events.map(e => e.phase)).toEqual(['intent', 'committed']);
  writeFileSync(path, candidate + '\n# unrelated edit\n');
  expect(() => rollbackPublishedGraphTemplate({ root, path, promotion: events[0].promotion, evidence, effectiveCap: 3 })).toThrow('changed');
});
test('invalid evidence and invalid candidate never publish', () => {
  const { root, path } = fixture();
  expect(() => publishGraphTemplate({ root, path, candidateSource: candidate, reason: 'test', evidence: { ...evidence, replay: false }, effectiveCap: 3 })).toThrow('evidence');
  expect(() => publishGraphTemplate({ root, path, candidateSource: 'bad: [yaml', reason: 'test', evidence, effectiveCap: 3 })).toThrow();
  expect(readFileSync(path, 'utf8')).toBe(source);
});

test('actual ledger append failure after publication is reconciled by a restarted process', () => {
  const { root, path } = fixture();
  const journal = join(root, 'graph-supervisors/actions.jsonl');
  const saved = `${journal}.saved`;
  expect(() => publishGraphTemplate({ root, path, candidateSource: candidate, reason: 'ledger fault', evidence, effectiveCap: 3,
    injectAfterPublication: () => { renameSync(journal, saved); mkdirSync(journal); } })).toThrow();
  expect(readFileSync(path, 'utf8')).toBe(candidate);
  rmdirSync(journal);
  renameSync(saved, journal);
  const modulePath = new URL('./graph-template-publication.ts', import.meta.url).pathname;
  const child = spawnSync(process.execPath, ['-e', `import { recoverGraphPublications } from ${JSON.stringify(modulePath)}; recoverGraphPublications(${JSON.stringify(root)});`], { encoding: 'utf8' });
  expect(child.status).toBe(0);
  const events = readFileSync(journal, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(events.map(event => event.phase)).toEqual(['intent', 'committed']);
});

test('restart recovers a process killed after publication while holding the lock', () => {
  const { root, path } = fixture();
  const modulePath = new URL('./graph-template-publication.ts', import.meta.url).pathname;
  const child = spawnSync(process.execPath, ['-e', `
    import { publishGraphTemplate } from ${JSON.stringify(modulePath)};
    publishGraphTemplate({ root: ${JSON.stringify(root)}, path: ${JSON.stringify(path)},
      candidateSource: ${JSON.stringify(candidate)}, reason: 'crash',
      evidence: ${JSON.stringify(evidence)}, effectiveCap: 3,
      injectAfterPublication: () => process.kill(process.pid, 'SIGKILL') });
  `], { encoding: 'utf8' });
  expect(child.signal).toBe('SIGKILL');
  expect(readFileSync(path, 'utf8')).toBe(candidate);
  recoverGraphPublications(root);
  const events = readFileSync(join(root, 'graph-supervisors/actions.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(events.map(event => event.phase)).toEqual(['intent', 'committed']);
});

// Integration of the real cap calculation and publication journal in a synthetic
// world. Evidence here is a fixture, not a verification of production provenance.
test('synthetic inherited L0-L3 caps gate promotion and rollback with evidence journal', () => {
  const { root, path } = fixture();
  for (const parent of [0, 1, 2, 3] as CapLevel[]) {
    for (const own of [0, 1, 2, 3] as CapLevel[]) {
      const graph = lowerGraphV2([
        'apiVersion: elanous.dev/graph/v2',
        'graph: { id: cap-sim, version: 1.0.0, layer: unit, purpose: simulation }',
        `cap: L${own}`, 'entry: probe', 'nodes:',
        '  - { id: probe, type: store, requires: store.read@1, with: { op: list, collection: scraps } }',
        'edges:', '  - { from: probe, on: outcome, map: { ok: done } }',
        'terminal: [done]', '',
      ].join('\n'));
      expect(graph.errors).toEqual([]);
      const run = graphRunCap(graph.template!, parent)!;
      const effectiveCap = nodeEffectiveCap(graph.template!, run, 'probe')!;
      expect(Number(effectiveCap)).toBe(Math.min(parent, own));
      if (effectiveCap < 3) {
        expect(() => publishGraphTemplate({ root, path, candidateSource: candidate, reason: 'sim', evidence, effectiveCap })).toThrow('L3');
        expect(readFileSync(path, 'utf8')).toBe(source);
        continue;
      }
      for (const ev of [{ ...evidence, kpi: NaN }, { ...evidence, replay: false }, { ...evidence, backtest: false }, { ...evidence, runIds: [] }]) {
        expect(() => publishGraphTemplate({ root, path, candidateSource: candidate, reason: 'sim', evidence: ev, effectiveCap })).toThrow();
        expect(readFileSync(path, 'utf8')).toBe(source);
      }
      const promotion = publishGraphTemplate({ root, path, candidateSource: candidate, reason: 'sim', evidence, effectiveCap });
      expect(readFileSync(path, 'utf8')).toBe(candidate);
      for (const lowerCap of [0, 1, 2]) {
        expect(() => rollbackPublishedGraphTemplate({ root, path, promotion, evidence, effectiveCap: lowerCap })).toThrow('L3');
        expect(readFileSync(path, 'utf8')).toBe(candidate);
      }
      rollbackPublishedGraphTemplate({ root, path, promotion, evidence, effectiveCap });
      expect(readFileSync(path, 'utf8')).toBe(source);
      const events = readFileSync(join(root, 'graph-supervisors/actions.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      expect(events.map(e => [e.phase, e.operation])).toEqual([['intent', 'promote'], ['committed', undefined], ['intent', 'rollback'], ['committed', undefined]]);
      expect(events[0].evidence).toEqual(evidence);
      expect(events[2].evidence).toEqual(evidence);
    }
  }
});
