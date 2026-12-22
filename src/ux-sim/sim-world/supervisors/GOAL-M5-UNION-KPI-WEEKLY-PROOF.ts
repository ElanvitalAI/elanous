import { parse } from 'yaml';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runWeekly, type WeeklyDeps } from '../../../../scripts/rhythm/weekly.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-UNION-KPI-WEEKLY-PROOF',
  title: 'Weekly union cohort counts passes, completion, median, landings and green evidence',
  async run(ctx) {
    const root = ctx.universeRoot;
    const graphId = parse(readFileSync(new URL('../../../../graphs/policies/union-weekly.yaml', import.meta.url), 'utf8')).graph_id;
    const directory = join(root, 'graph-runs', graphId);
    mkdirSync(directory, { recursive: true });
    const start = '2026-12-13T15:00:00.000Z';
    const cutoff = '2026-12-20T15:00:00.000Z';
    const node = (nodeId: string, outcome: string, endedAt: string) => ({
      nodeId, ok: true, executed: true, exit: 0, endedAt, output: JSON.stringify({ outcome }),
    });
    const put = (runId: string, minutes: number, extra: Record<string, unknown> = {}) => {
      const finishedAt = new Date(Date.parse(start) + minutes * 60_000).toISOString();
      writeFileSync(join(directory, `${runId}.json`), JSON.stringify({
        graphId, runId, startedAt: start, finishedAt, status: 'done',
        input: { context: { cell: `CELL-${runId}` } },
        nodes: ['make', 'review', 'verify', 'supervise', 'aggregate', 'receipt'].map(id => node(id, 'done', finishedAt)), ...extra,
      }));
    };
    put('a', 10); put('b', 30);
    put('failed', 5, { status: 'failed', nodes: [node('make', 'done', start), node('review', 'FAIL', start)] });
    put('open', 1, { status: 'running', finishedAt: undefined, nodes: [] });
    put('late', 1, { finishedAt: cutoff, nodes: [node('make', 'done', cutoff)] });
    put('old', 1, { startedAt: '2026-12-13T14:59:59.999Z' });
    put('next', 1, { startedAt: cutoff });
    put('preview', 1, { dryRun: true });
    const deps: WeeklyDeps = {
      root, now: () => new Date('2026-12-21T00:00:00Z'), vaultRoot: null, sendEnabled: false, log: () => {},
      landings: async () => [
        { title: '[OP] Feature (CELL-a)', seat: 'OP', mergedAt: start, prNumber: 1 },
        { title: '[OP] Feature (CELL-a)', seat: 'OP', mergedAt: start, prNumber: 1 },
        { title: '[OP] Feature (CELL-b)', seat: 'OP', mergedAt: cutoff, prNumber: 2 },
        { title: '[OP] Unrelated (OTHER)', seat: 'OP', mergedAt: start, prNumber: 3 },
      ],
      release: async () => { throw new Error('No release fixture'); }, decisions: async () => [],
    };
    const result = await runWeekly({ stage: 'collect' }, deps);
    const expected = '| 2026-12-14 | 11 | 2/5 (40.0%) | 20.0 | 1 | 2 |';
    assert.ok(result.markdown.includes(expected), result.markdown);
    assert.ok(readFileSync(result.file, 'utf8').includes(expected));
    assert.equal(result.sections.union, 'ok');
    assert.ok((await runWeekly({ stage: 'compose' }, deps)).markdown.includes(expected));
    ctx.recorder.event('union.weekly', { expected, synthetic: true });
    const unavailable = await runWeekly({ stage: 'collect' }, { ...deps, landings: async () => { throw new Error('offline'); } });
    assert.ok(unavailable.markdown.includes('| 20.0 | unavailable | 2 |'));
    // Missing/malformed evidence cannot masquerade as zero activity or green.
    writeFileSync(join(directory, 'broken.json'), '{');
    const broken = await runWeekly({ stage: 'collect' }, deps);
    assert.equal(broken.sections.union, 'unreadable');
    assert.ok(broken.markdown.includes('Unavailable ·'));
    assert.equal((await runWeekly({ stage: 'compose' }, deps)).sections.union, 'unreadable');
    rmSync(directory, { recursive: true });
    assert.equal((await runWeekly({ stage: 'collect' }, deps)).sections.union, 'unreadable');
    mkdirSync(directory);
    assert.ok((await runWeekly({ stage: 'collect' }, deps)).markdown.includes('| 0 | 0/0 (n/a) | n/a | 0 | 0 |'));
    // Process lifecycle edges are n/a: this reporting path spawns no processes.
    return { ok: true };
  },
}];
