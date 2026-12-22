import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { simWorldScenarios } from './GOAL-RTCU-NEEDS-HUMAN-ONE-THING-CARD-PROOF.js';
import { runOutputFirstCard } from '../../../rtcu/output-first-card.js';

test('synthetic supervisor blockage reaches one rendered chat card with one human action', async () => {
  const scenario = simWorldScenarios[0]!;
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === scenario.id)).toBe(true);
  const universeRoot = mkdtempSync(join(tmpdir(), 'rtcu-one-thing-'));
  try {
    expect(await scenario.run({ world: 'supervisors', scenarioId: scenario.id, engine: 'legacy', seed: 1,
      universeRoot, random: () => 0, device: () => { throw new Error('no device'); },
      recorder: { event() {} } as unknown as SimWorldScenarioContext['recorder'],
    })).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('remaining supervisor stops give a specific single-line handoff; done has none', async () => {
  for (const [kind, action] of [
    ['time-limit', 'Ask for a smaller part of this task.'],
    ['out-of-target', 'Name the app this task should use.'],
    ['unconfirmed-irreversible', 'Review the pending action in View process.'],
    ['unclassifiable', 'Describe the intended next step in plain language.'],
    ['done', undefined],
  ] as const) {
    const card = await runOutputFirstCard({ say: 'Make a note', app: 'Synthetic app' },
      { graph: 'one-thing', run: kind, node: 'hand' }, {
        focus: { current: () => 'unchanged' },
        provider: async () => ({ ok: kind === 'done', outcome: kind === 'done' ? 'done' : 'needs-human', evidence: { stopReason: `supervisor: ${kind}` } }),
      });
    expect(card.blocked?.humanAction).toBe(action);
    if (action) {
      expect(card.blocked!.what).not.toBe('The screen task could not finish.');
      expect(card.blocked!.humanAction).not.toMatch(/[\r\n]/);
    }
  }
});
