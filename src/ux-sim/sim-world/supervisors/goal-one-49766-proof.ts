import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runWeekly, type WeeklyDeps } from '../../../../scripts/rhythm/weekly.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-49766-PROOF',
  title: 'Weekly reports preserve incomplete and legacy evidence',
  async run(ctx) {
    const root = ctx.universeRoot;
    const graphId = parse(readFileSync(new URL('../../../../graphs/policies/union-weekly.yaml', import.meta.url), 'utf8')).graph_id;
    const dir = join(root, 'graph-runs', graphId);
    mkdirSync(dir, { recursive: true });
    const start = '2026-12-13T15:00:00.000Z';
    const finish = '2026-12-13T15:10:00.000Z';
    const makeNode = (nodeId: string) => ({ nodeId, ok: true, executed: true, exit: 0, endedAt: finish, output: '{"outcome":"done"}' });
    const node = makeNode('receipt');
    const valid = { graphId, runId: 'run', startedAt: start, finishedAt: finish, status: 'done', input: { context: { cell: 'CELL-X' } }, nodes: [node] };
    const path = join(dir, 'run.json');
    const deps: WeeklyDeps = { root, now: () => new Date('2026-12-21T00:00:00Z'), vaultRoot: null, sendEnabled: false, log: () => {},
      landings: async () => [{ title: 'Feature (CELL-X)', seat: 'OP', mergedAt: finish, prNumber: 1 }],
      release: async () => { throw new Error('offline'); }, decisions: async () => [] };
    for (const bad of [
      { ...valid, status: undefined }, { ...valid, finishedAt: undefined }, { ...valid, finishedAt: 'invalid' },
      { ...valid, finishedAt: '2026-12-13T14:00:00.000Z' },
      { ...valid, nodes: [{ ...node, ok: undefined }] }, { ...valid, nodes: [{ ...node, endedAt: undefined }] },
      { ...valid, nodes: [{ ...node, output: undefined }] },
    ]) {
      writeFileSync(path, JSON.stringify(bad));
      const report = await runWeekly({ stage: 'collect' }, deps);
      assert.equal(report.sections.union, 'unreadable', JSON.stringify(bad));
      assert.match(readFileSync(report.file, 'utf8'), /## Union weekly KPI\nUnavailable ·/);
      assert.equal((await runWeekly({ stage: 'compose' }, deps)).sections.union, 'unreadable');
    }
    for (const input of [{}, { context: { cell: 42 } }, { context: { cell: '  ' } }]) {
      writeFileSync(path, JSON.stringify({ ...valid, input }));
      const report = await runWeekly({ stage: 'collect' }, deps);
      assert.equal(report.sections.union, 'ok');
      assert.match(report.markdown, /\| 10\.0 \| unavailable \| 1 \|/);
      assert.match(readFileSync(report.file, 'utf8'), /\| 10\.0 \| unavailable \| 1 \|/);
    }
    writeFileSync(path, JSON.stringify(valid));
    const current = await runWeekly({ stage: 'collect' }, deps);
    assert.match(current.markdown, /\| 10\.0 \| 1 \| 1 \|/);
    const legacy = current.markdown.replace(/\n\n## Union weekly KPI\n[\s\S]*?(?=\n\n## |$)/, '');
    assert.notEqual(legacy, current.markdown);
    writeFileSync(current.file, legacy);
    const composed = await runWeekly({ stage: 'compose' }, deps);
    assert.equal(composed.sections.union, 'unreadable');
    assert.match(composed.markdown, /## Union weekly KPI\nUnavailable ·/);
    const delivered = await runWeekly({ stage: 'deliver' }, deps);
    assert.equal(delivered.sections.union, 'unreadable');
    assert.match(delivered.markdown, /## Union weekly KPI\nUnavailable ·/);
    assert.match(readFileSync(current.file, 'utf8'), /## Union weekly KPI\nUnavailable ·/);
    writeFileSync(current.file, legacy);
    const directDelivery = await runWeekly({ stage: 'deliver' }, deps);
    assert.equal(directDelivery.sections.union, 'unreadable');
    assert.match(readFileSync(current.file, 'utf8'), /## Union weekly KPI\nUnavailable ·/);
    ctx.recorder.event('weekly.evidence', { incomplete: 'unreadable', missingCell: 'unavailable', legacy: 'unreadable' });
    return { ok: true };
  },
}];
