import { test, expect, spyOn } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { buildMemoryInjection, recordMemoryTurnUsage, saveMemory } from '../memory.js';

test('global chat turn emits quality for an actual retrieval and a miss without contents', () => {
  const root = mkdtempSync(join(tmpdir(), 'global-recall-quality-'));
  const rows: Array<Record<string, unknown>> = [];
  const spy = spyOn(debug, 'log').mockImplementation(((category: string, event: string, data: Record<string, unknown>) => {
    if (category === 'memory.recall' && event === 'quality') rows.push(data);
  }) as typeof debug.log);
  try {
    saveMemory({ type: 'project', name: 'deploy window policy', description: 'deploy window policy', body: 'private answer' }, root, { mode: 'shadow' });
    const hit = buildMemoryInjection('deploy window policy', { minScore: 1 }, root); // 출처: #41229 fixture — require a positive match score.
    expect(hit.injectedIds.length).toBe(1);
    recordMemoryTurnUsage('deploy window policy', hit, root);
    const miss = buildMemoryInjection('unrelated banana galaxy', { minScore: 1 }, root); // 출처: #41229 fixture — same threshold for the unrelated query.
    expect(miss.injectedIds).toEqual([]);
    recordMemoryTurnUsage('unrelated banana galaxy', miss, root);
    expect(rows).toEqual([
      { store: 'global', via: 'turn', turns: 1, hitTurns: 1, hitRatio: 1, recalled: 1, stale: 0, staleRatio: 0 },
      { store: 'global', via: 'turn', turns: 1, hitTurns: 0, hitRatio: 0, recalled: 0, stale: 0, staleRatio: 0 },
    ]);
    expect(JSON.stringify(rows)).not.toContain('private answer');
  } finally {
    spy.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});
