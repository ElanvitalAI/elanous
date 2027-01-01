import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldRecorder } from '../recorder.js';
import { simWorldScenarios } from './GOAL-SUBAGENT-FLEET-HARVEST-PATCH-TO-PR-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'subagent-harvest-'));
  try {
    const run = { world: 'elan-organ', engine: 'graph', seed: 1 } as const;
    const recorder = createSimWorldRecorder({ ...run, dir: universeRoot, scenario: scene.id });
    const checks: Record<string, unknown>[] = [];
    const event = recorder.event.bind(recorder);
    recorder.event = (name, data) => {
      if (data && typeof data === 'object' && 'checks' in data) checks.push((data as { checks: Record<string, unknown> }).checks);
      event(name, data);
    };
    expect(await scene.run({ ...run, scenarioId: scene.id, universeRoot, random: () => 0,
      device: () => { throw Error('No devices'); },
      recorder,
      readProduct: () => { throw new Error('Unexpected product read'); },
    })).toEqual({ ok: true });
    if (scene.id === 'GOAL-SUBAGENT-FLEET-HARVEST-PATCH-TO-PR-PROOF') expect(checks.at(-1)?.handoff).toBe(true);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

import { runSimWorlds } from '../kernel.js';
test('registered harvest scenes pass both SimKit engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'subagent-harvest-pack-'));
  try {
    for (const scene of simWorldScenarios) {
      const result = await runSimWorlds({ worldId: 'elan-organ', seed: 1, engine: 'both', only: scene.id,
        stateRoot: root, runId: scene.id, expectBaseFile: null, isolate: 'inline' });
      expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

import { shipLocal, loadShipToHqPolicy } from '../../../worker/capsule-ship-to-hq.js';
import { workerFleetPolicyPath } from '../../../worker/fleet.js';
test('an unreadable commit count cannot become a no-change receipt', () => {
  for (const count of ['', 'unknown', '-1']) {
    const result = shipLocal({ id: 'synthetic', goalId: 'SYNTHETIC-PATCH', goal: 'Edit', baseSha: 'a'.repeat(40),
      end: { state: 'done', turns: 1, sessionId: null, reason: 'synthetic', reply: '' },
      policy: loadShipToHqPolicy(workerFleetPolicyPath()),
      git: args => { if (args[0] === 'status') return ''; if (args[0] === 'rev-list') return count; if (args[0] === 'rev-parse') return 'a'.repeat(40); throw Error('Unexpected write'); },
    });
    expect(result.noChange).toBeUndefined();
    expect(result.line).toContain('ship-to-hq failed: Invalid commit count');
  }
});

import { loadSalvagePushPolicy, salvagePush } from '../../../worker/capsule-salvage-push.js';
test('local salvage rejects unreadable commit counts without writing or claiming no-change', () => {
  for (const count of ['', 'unknown', '-1']) {
    const result = salvagePush({ id: 'synthetic', goalId: 'SYNTHETIC-PATCH', goal: 'Edit', baseSha: 'a'.repeat(40),
      end: { state: 'blocked', turns: 1, sessionId: null, reason: 'done without artifact', reply: '' },
      policy: loadSalvagePushPolicy(workerFleetPolicyPath()),
      ops: { git: args => { if (args[0] === 'status') return ''; if (args[0] === 'rev-list') return count; if (args[0] === 'rev-parse') return 'a'.repeat(40); throw Error('Unexpected write'); },
        openDraftPr: () => { throw Error('Unexpected PR'); } },
    });
    expect(result.noChange).toBeUndefined();
    expect(result.pushed).toBe(false);
    expect(result.line).toBe('salvage push failed: Invalid commit count from git');
  }
});
