import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCard } from '../../loop-agent/card.js';
import { tickAgent } from '../../loop-agent/runtime.js';
import { fileAgentMemory } from '../../loop-agent/memory.js';
import { runLandTrain } from './body.js';
import { LAND_TRAIN_POLICY, trainLessonSink } from './live.js';
import { parseLandTrainPolicy } from './plan.js';

test('a train autopsy reaches both sinks and can be recalled on the next wake', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-knowhow-'));
  const knowhowFile = join(root, 'landing-knowhow.md');
  const stateRoot = join(root, 'instance');
  const errors: string[] = [];
  const rememberLesson = trainLessonSink(stateRoot, 15_000, line => errors.push(line));
  const car = { pr: 42, head: 'example-head', files: ['src/levers.ts'], changedLines: 1, priorRefusals: 0, receipt: 'receipt' };
  try {
    const result = await runLandTrain([car], {
      main: async () => 'main-head',
      build: async () => ({ commit: 'train-head', merged: [car], conflicts: [] }),
      check: async () => ({ verdict: 'green', detail: 'combined pass' }),
      land: async () => ({ landed: false, detail: 'Receipt digest missing' }),
      lesson: line => appendFileSync(knowhowFile, line + '\n'),
      rememberLesson,
      now: () => Date.now(),
      ledger: () => {},
    }, parseLandTrainPolicy(readFileSync(LAND_TRAIN_POLICY, 'utf8')), { root: join(root, 'runs') });
    expect(result.refused.map(r => r.pr)).toEqual([42]);
    expect(readFileSync(knowhowFile, 'utf8')).toContain('land-train refused #42@example-head');
    expect(errors).toEqual([]);
    const memory = fileAgentMemory(stateRoot, 'train-manager', 'COS');
    let recalled = '';
    await tickAgent(loadCard('train-manager'), {
      async observe(ctx) {
        recalled = ctx.recall?.text ?? '';
        return { kpi: 0, facts: [], subjects: [] };
      },
      plan: () => [],
      actions: {},
    }, { memory, beat: () => {}, post: () => null });
    expect(recalled).toContain('Landing train refused for #42');
    expect(recalled).toContain('Receipt digest missing');
    expect(recalled).toContain('Autopsy route:');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 25_000);
