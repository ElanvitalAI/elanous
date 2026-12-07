import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('chat_answer_dup_sentence preserves the full paragraph exactly once', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'chat-answer-replay-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'desktop',
      only: 'CHAT-ANSWER-DUP-SENTENCE',
      seed: 1,
      engine: 'legacy',
      stateRoot,
      runId: 'chat-answer-dup-sentence',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(summary.scenarios.map(({ actual, verdict, diffFirstLine }) =>
      ({ actual, verdict, diffFirstLine }))).toEqual([
      { actual: 'pass', verdict: 'pass', diffFirstLine: null },
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
