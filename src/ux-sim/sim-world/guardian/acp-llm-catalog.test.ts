import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('ACP-LLM-CATALOG records native streams and a reused worker for both adapters', async () => {
  const root = mkdtempSync(join(tmpdir(), 'acp-catalog-'));
  try {
    const result = await runSimWorlds({
      worldId: 'guardian', only: 'ACP-LLM-CATALOG', engine: 'graph', seed: 1,
      stateRoot: root, runId: 'acp-catalog-test', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios).toHaveLength(1);
    const [scene] = result.scenarios;
    expect(scene).toMatchObject({ actual: 'pass', verdict: 'pass' });
    const events = readFileSync(join(scene!.dir, 'events.jsonl'), 'utf8').trim().split('\n')
      .map((line) => JSON.parse(line)).filter((event) => event.kind === 'acp-catalog.turn');
    expect(events.map(({ data }) => [data.provider, data.warmProcess, data.busy])).toEqual([
      ['acp:agy', false, 0], ['acp:agy', true, 0],
      ['acp:claude', false, 0], ['acp:claude', true, 0],
    ]);
    for (const { data } of events) {
      expect(data.eventTypes).toEqual(['text', 'text', 'text', 'usage', 'finish']);
      expect(data.deltas).toEqual(['one ', 'two ', 'three']);
      expect(data.usage).toMatchObject({ provider: data.provider, inputTokens: 21654, outputTokens: 29 });
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
