import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadHostTagSchema } from '../kit/resource-facts/host-tags.js';
import { writeHost } from './host-registry.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import * as world from './world-summary.js';

test('world ledger brain tags restrict hand assignment on the tagged host only', () => {
  // The mission TMPDIR may sit inside the production state root, where test writes are guarded.
  const root = mkdtempSync(join('/tmp', 'world-ledger-brain-axis-'));
  try {
    const ledger = join(root, 'events.jsonl');
    const schema = loadHostTagSchema();
    const now = new Date();
    const host = 'fixture-hand-host';
    const by = schema.guardianWriters[0]!;
    const tags = ['brain:codex', 'brain:grok'];
    expect(writeHost({ op: 'add', host, by, reason: 'fixture' }, { ledgerPath: ledger, now }).result).toBe('applied');
    expect(writeHost({ op: 'tag', host, by, reason: 'fixture', addTags: tags }, { ledgerPath: ledger, now }).result).toBe('applied');
    const digest = world.liveWorldDigest(now, ledger)!;
    expect(digest.hostBrains[host]).toEqual(['codex', 'grok']);
    expect(world.handBrainExclusion(digest.hostBrains, host, 'acp:claude')).toContain('brain:claude');
    expect(world.handBrainExclusion(digest.hostBrains, host, 'codex')).toBeNull();
    expect(world.handBrainExclusion(digest.hostBrains, host)).toContain('brain:unknown');
    expect(world.handBrainExclusion(digest.hostBrains, 'fixture-other-host', 'acp:claude')).toBeNull();
    expect(writeHost({ op: 'tag', host, by, reason: 'restore legacy eligibility', removeTags: tags }, { ledgerPath: ledger, now }).result).toBe('applied');
    expect(world.handBrainExclusion(world.readWorldHostBrains(now, ledger), host, 'acp:claude')).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('supervisors scene pins the DSP rejection and the eligible hand assignment', async () => {
  const stateRoot = mkdtempSync(join('/tmp', 'world-ledger-brain-axis-sim-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors', seed: 1, engine: 'both', only: 'WORLD-LEDGER-BRAIN-AXIS',
      stateRoot, runId: 'world-ledger-brain-axis', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.engine, row.scenario, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'WORLD-LEDGER-BRAIN-AXIS', 'pass', null],
      ['graph', 'WORLD-LEDGER-BRAIN-AXIS', 'pass', null],
    ]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
