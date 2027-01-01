import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boardingVerdicts } from './boarding-verdict.js';
import { queueDropFile } from './queue-drop.js';

test('the handoff startup graph does not load the queue-drop command', async () => {
  const imports: string[] = [];
  const result = await Bun.build({
    entrypoints: [new URL('./upgrade-handoff.ts', import.meta.url).pathname],
    target: 'bun',
    plugins: [{ name: 'observe-imports', setup(build) {
      build.onResolve({ filter: /queue-drop\.js$/ }, args => { imports.push(args.path); });
    } }],
  });
  expect(result.success).toBe(true);
  expect(imports).toEqual([]);
});

test('the public drop path and the boarding reader use the same on-disk record', () => {
  const root = mkdtempSync(join(tmpdir(), 'boarding-verdict-'));
  try {
    const queue = join(root, 'lane');
    expect(queueDropFile(queue)).toBe(join(root, 'lane.drops.jsonl'));
    writeFileSync(join(root, 'lane.drops.jsonl'), '{"pr":42,"head":"abcdef123456","at":"2026-01-01T00:00:00Z"}\n');
    const verdict = boardingVerdicts(join(root, 'ledger'), queue)();
    expect(verdict(42, { head: 'abcdef123456' })).toBe('dropped');
    expect(verdict(42, { head: '111111111111' })).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
