import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './PLAYBOOK-OFFICE-CLONES-ARE-TEST-MACHINES.js';
import { officePolicy, registerOfficeMember } from '../../../land-graph/win-office.js';
import { openTestMachines } from '../../../kit/test-machines/index.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { join } from 'node:path';

test('PLAYBOOK-OFFICE-CLONES-ARE-TEST-MACHINES: three clones reserve once and stay on reserved down', async () => {
  const events: Array<[string, unknown]> = [];
  const universeRoot = mkdtempSync(`${tmpdir()}/office-clones-`);
  const ctx = {
    world: 'desktop',
    scenarioId: simWorldScenarios[0]!.id,
    engine: 'legacy',
    seed: 1,
    universeRoot,
    recorder: { event: (name: string, data: unknown) => { events.push([name, data]); } },
  } as unknown as SimWorldScenarioContext;
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([['playbook.office-clones', { rows: 3, guardianGaps: 0, fourth: true }]]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});

test('office member registration publishes and retires its test machine through the real entry point', () => {
  const root = mkdtempSync(join(tmpdir(), 'office-registration-'));
  try {
    const deps = { ledgerPath: join(root, 'ledger.jsonl'), schema: loadHostTagSchema() };
    const policy = officePolicy();
    const machines = openTestMachines({ root });
    registerOfficeMember('local', 'base', 'clone', true, policy, deps);
    registerOfficeMember('local', 'base', 'clone', true, policy, deps);
    expect(machines.list().map(row => row.id)).toEqual(['office:local:clone']);
    registerOfficeMember('local', 'base', 'clone', false, policy, deps);
    expect(machines.list()).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
