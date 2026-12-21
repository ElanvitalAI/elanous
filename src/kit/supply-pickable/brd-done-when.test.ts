// SUPPLY-KPI-PICKABLE-PER-IDLE (r1c m4): graphs/loop-agents/brd/goal.yaml is GENERATED from agent.yaml (`eln loop agent gen brd` ·
// the lint refuses drift) — the generated done_when names the new control KPI and the shipped goal.yaml is that generation.
import { expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import { lintAgentDir } from '../../loop-agent/v3/agent-yaml.js';

test('brd: the generated done_when names pickablePerIdle (not the stock) · goal.yaml has no drift from agent.yaml', () => {
  const r = lintAgentDir(join(resolve(import.meta.dir, '../../..'), 'graphs/loop-agents/brd'));
  expect(r.errors.filter(e => e.includes('drift'))).toEqual([]);
  expect(r.ok).toBe(true);
  const done = (r.compiled as unknown as { doneWhen?: string[] } | null)?.doneWhen ?? [];
  expect(done[0]).toContain('pickablePerIdle');
  expect(done.join(' ')).not.toContain('readyCells');
});
