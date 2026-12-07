import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('ACP-LLM-PR2-ATTACH records attachment delivery on both native routes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'acp-attach-'));
  try {
    const result = await runSimWorlds({
      worldId: 'guardian', only: 'ACP-LLM-PR2-ATTACH', engine: 'graph', seed: 1,
      stateRoot: root, runId: 'acp-attach-test', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios).toHaveLength(1);
    const [scene] = result.scenarios;
    expect(scene).toMatchObject({ actual: 'pass', verdict: 'pass' });
    const receipts = readFileSync(join(scene!.dir, 'events.jsonl'), 'utf8').trim().split('\n')
      .map((line) => JSON.parse(line)).filter((event) => event.kind === 'acp-attach.receipt');
    expect(receipts.map(({ data }) => data.provider)).toEqual(['acp:agy', 'acp:claude']);
    for (const { data } of receipts) {
      expect(data.blocks.map(({ type }: { type: string }) => type)).toEqual([
        'text', 'image', 'image', 'resource', 'resource',
      ]);
      expect(data.finish).toBe('stop');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
