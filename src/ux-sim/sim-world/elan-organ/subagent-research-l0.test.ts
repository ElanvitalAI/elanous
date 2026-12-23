import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import { simWorldScenarios } from './subagent-research-l0.js';
import { readSimWorldExpectTable } from '../expect-load.js';
import { researchL0Envelope } from '../../../worker/fleet-research-l0.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'research-l0-'));
  try {
    expect(await scene.run({ universeRoot: root, scenarioId: scene.id, recorder: { event() {}, step() {} } } as never)).toEqual({ ok: true });
    const table = readSimWorldExpectTable(join(import.meta.dir, '../../worlds/expect/elan-organ/subagent-research-l0.json'));
    expect(table.entries[`elan-organ/${scene.id}`].expect).toBe('green');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('L0 rejects incompatible verbs and workspace requests before placement', () => {
  const env = { taskId: 'fixture', description: '', prompt: '', payer: null, universe: 'test' };
  expect(() => researchL0Envelope({ ...env, workKind: 'make' })).toThrow('research verb');
  expect(() => researchL0Envelope({ ...env, workKind: 'research', size: { needsWorkspace: true } })).toThrow('workspace');
});

test('registered research pack is green through both SimKit engines', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'research-l0-simkit-'));
  try {
    const result = await runSimKit({ ref: 'elan-organ/subagent-research-l0', seeds: [1], engine: 'both',
      isolate: 'inline', parent, publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true } });
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 4, pass: 4, failures: 0 });
    for (const run of result.receipt.runs) expect(run.verdicts).toEqual({ legacy: 'pass', graph: 'pass' });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 60_000);
