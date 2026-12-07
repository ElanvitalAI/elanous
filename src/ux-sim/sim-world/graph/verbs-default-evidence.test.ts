import { expect, test } from 'bun:test';
import { graphTerminalStatus } from '../../../worker/child-harness-graph.js';
import { COMPOSITION_ROOT } from '../../../task-agent/task-hand.js';
import { checkVerbEvidence, verbEvidenceBlock, type VerbEvidenceManifest } from './verbs-default-evidence.js';
import { syntheticVerbEvidence } from './verbs-default-done-when.js';

test('the evidence gate rejects a green pack with no observed child runs', () => {
  const manifest: VerbEvidenceManifest = {
    source: 'live',
    simulation: { verdict: 'green', digest: '123456789abc' },
    runs: [],
  };
  expect(checkVerbEvidence(manifest, '')).toContain('Expected one child run per catalog verb with distinct run IDs');
});

test('the child harness can judge all three compositions used for the seven verb runs', () => {
  for (const completion of ['watch-brief', 'decision-support', 'ops-action']) {
    expect(graphTerminalStatus(`graphs/work/${completion}.yaml`, COMPOSITION_ROOT)).toEqual({
      done: 'done', failed: 'failed',
    });
  }
});

test('a successful child terminal alone does not prove its target verb executed', () => {
  const manifest = structuredClone(syntheticVerbEvidence);
  const runs = manifest.runs.map(run => run.verb === 'verify' ? { ...run, unitCalls: [] } : run);
  const missing = { ...manifest, runs };
  expect(checkVerbEvidence(missing, verbEvidenceBlock(missing))).toEqual([
    'verify: successful verb execution was not observed',
  ]);
});
