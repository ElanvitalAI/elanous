import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLessonLoopReceipt } from './op-proxy-lesson-receipt.js';

test('OP-PROXY-LESSON-LOOP synthetic receipt: every done-when scenario observed in the test universe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'op-proxy-receipt-test-'));
  try {
    const receipt = await runLessonLoopReceipt({ root });
    console.log(JSON.stringify(receipt.scenarios.map(s => ({ id: s.id, pass: s.pass, observed: s.observed }))));
    expect(receipt.scenarios.map(s => s.id)).toEqual([
      'incident-card-retro-kpi', 'actionless-retro-incomplete', 'duplicate-and-concurrent-one-card',
      'card-write-failure-visible', 'readback-failure-visible', 'restart-keeps-card-and-retro', 'large-incident-edge',
    ]);
    for (const s of receipt.scenarios) expect({ id: s.id, pass: s.pass, observed: s.observed }).toMatchObject({ id: s.id, pass: true });
    expect(receipt.pass).toBe(true);
    const main = receipt.scenarios[0]!.observed;
    expect(main).toMatchObject({ cards: 1, readback: true, opEvalFirstLine: true, kpiBefore: 0, kpiAfter: 1, kpiLater: 0 });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);

test('the receipt command refuses anything but the test universe', () => {
  const script = new URL('./op-proxy-lesson-receipt.ts', import.meta.url).pathname;
  for (const args of [[], ['--universe', 'prod', '--synthetic-receipt'], ['--universe', 'test']]) {
    const r = Bun.spawnSync([process.execPath, script, ...args], { stdout: 'pipe', stderr: 'pipe' });
    expect(r.exitCode).toBe(2);
  }
});
