// AGY-MISSION-DIRECTIVE-PROMPT-2 — the live mission path is runMissionOutWorker.
// The cell names harness-body, but the prompt the agy hand receives is built
// here: one directive, then the task, and the turn ends. No second prompt asks
// the hand to check its own answer after completion.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../agent-mission/mission-out.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test('live agy mission prompt ends on the directive and does not ask for a post-completion self-check', async () => {
  const root = mkdtempSync(join(tmpdir(), 'live-directive-'));
  roots.push(root);
  const store = createMissionOutStore(root);
  const task = 'Report the result of 2 + 2.';
  const record = store.create({
    agent: 'agy',
    cwd: root,
    prompt: task,
    outputPath: join(root, 'out.txt'),
    targetOutputPath: join(root, 'target.txt'),
  });
  const prompts: string[] = [];
  await runMissionOutWorker(root, record.missionId, async (mission, prompt) => {
    prompts.push(prompt);
    writeFileSync(mission.outputPath, '4');
    return { code: 0 };
  });

  expect(prompts).toHaveLength(1);
  const prompt = prompts[0]!;
  const [directive, blank, ...rest] = prompt.split('\n');
  expect(directive).toBe(
    `Directive: Complete the task below, write your final answer to ${JSON.stringify(record.outputPath)}, then end the turn immediately.`,
  );
  expect(blank).toBe('');
  expect(rest.join('\n')).toBe(task);
  for (const word of ['mission reply', '--done', 'mission status', 'check the', 'check that', 'verify', 'self-check']) {
    expect(prompt.toLowerCase()).not.toContain(word);
  }
  expect(store.read(record.missionId)).toMatchObject({ status: 'completed', result: '4' });
});
