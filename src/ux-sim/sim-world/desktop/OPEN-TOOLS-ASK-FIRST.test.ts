import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { heavyCommand, openToolAsk, withTold } from '../../../acp/open-tool-ask.js';
import { runSimWorlds } from '../kernel.js';

test('Tools that act outside the chat ask first', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'open-tools-'));
  try {
    const result = await runSimWorlds({
      worldId: 'desktop', only: 'OPEN-TOOLS-ASK-FIRST', stateRoot, runId: 'open-tools', engine: 'legacy', seed: 1, isolate: 'inline',
      expectBaseFile: join(import.meta.dir, '../../worlds/expect/desktop/OPEN-TOOLS-ASK-FIRST.json'),
    });
    expect(result.scenarios.map((row) => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 60_000);

test('a job is judged by its command, also when only its time changes', () => {
  expect(openToolAsk('schedule_manage', { action: 'update', id: '1', cron: '0 8 * * *' }, () => 'scripts/send-report.ts')?.ko).toContain('밖으로 보내는');
  expect(openToolAsk('schedule_manage', { action: 'update', id: '1', cron: '0 8 * * *' }, () => 'scripts/summary.ts >> a.log')).toBeNull();
  expect(openToolAsk('schedule_manage', { action: 'disable', id: '1' }, () => 'rm -r old')).toBeNull();
  for (const plain of ['scripts/postpone-check.ts', 'bun border.ts', 'scripts/reorder-list.ts', 'scripts/format.ts']) expect([plain, heavyCommand(plain)]).toEqual([plain, null]);
  expect(['git push origin', 'cleanup --delete', 'auto-buy'].map(heavyCommand)).toEqual(['sends', 'deletes', 'pays']);
  // What failed was not done: nothing to undo.
  expect(withTold('skill_exec', {}, { error: 'no' })).toEqual({ error: 'no' });
});
