import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beginAgentTickResult, readAgentTickResult } from './trigger-tick-receipt.js';

test('only a door that writes receipts is asked for one; a cut tick is still not a success', () => {
  const root = mkdtempSync(join(tmpdir(), 'tick-receipt-'));
  expect(readAgentTickResult(root, 'guardian', 'r1', 'guardian')).toBe('ran');
  const context = join(root, 'context.json');
  writeFileSync(context, JSON.stringify({ graphId: 'dsp-agent', runId: 'r2', input: { graphId: 'dsp-agent' } }));
  const finish = beginAgentTickResult(root, 'dsp', context)!;
  expect(readAgentTickResult(root, 'dsp-agent', 'r2', 'dsp')).toBe('unknown');
  finish(true);
  expect(readAgentTickResult(root, 'dsp-agent', 'r2', 'dsp')).toBe('locked');
  finish(false);
  expect(readAgentTickResult(root, 'dsp-agent', 'r2', 'dsp')).toBe('ran');
  expect(readAgentTickResult(root, 'dsp-agent', 'r2', 'brd')).toBe('unknown');
});
