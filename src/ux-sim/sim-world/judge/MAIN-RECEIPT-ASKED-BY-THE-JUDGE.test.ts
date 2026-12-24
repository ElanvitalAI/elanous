import { test, expect, afterEach } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './MAIN-RECEIPT-ASKED-BY-THE-JUDGE.js';

const environment = { ...process.env };
afterEach(() => { process.env = { ...environment }; });
test('judge asks the real desk for main receipts and respects bounds', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'judge-main-'));
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot: root, seed: 1, recorder: { event() {} } } as never);
    if (!result.ok) console.error(result.diff);
    expect(result).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
