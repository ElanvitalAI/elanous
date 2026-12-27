import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './nexus-port-31415-probe-rest-e1.js';
import type { SimWorldScenarioContext } from '../types.js';
import { allocateSimIsolation } from '../../simkit/isolation.js';
import { loadSimKitPolicy } from '../../simkit/policy.js';
import { readFileSync } from 'node:fs';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly } from '../../../land-graph/train/proof-only.js';
import { checkNexusPort, loadNexusPortPolicy } from '../../../nexus/universe-ports.js';

test('proof-only landing requires an explicit tests-only reason for this scene', () => {
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  const files = [
    'src/ux-sim/sim-world/supervisors/nexus-port-31415-probe-rest-e1.ts',
    'src/ux-sim/sim-world/supervisors/nexus-port-31415-probe-rest-e1.sim.test.ts',
    'src/ux-sim/worlds/expect/supervisors/nexus-port-31415-probe-rest-e1.json',
  ].map(path => ({ path, removed: '0' }));
  const facts = { ...policy.proofOnly!, kinds: policy.systemLands!.kinds, body: '', names: ['NEXUS-PORT-31415-PROBE-REST-E1'], cells: [{ id: 'NEXUS-PORT-31415-PROBE-REST-E1', kind: 'code', owner: null }] };
  expect(proofOnly(files, facts)?.cell).toBe('NEXUS-PORT-31415-PROBE-REST-E1');
  expect(proofOnly(files, { ...facts, body: 'Changes: tests only — verifies Nexus port-policy behavior; no product repair is established.' })).toBeNull();
  expect(proofOnly(files, { ...facts, body: 'Changes: tests only —   ' })?.cell).toBe('NEXUS-PORT-31415-PROBE-REST-E1');
});

test('the complete PR file set needs the tests-only declaration', () => {
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  const files = [
    'src/ux-sim/sim-world/supervisors/LAND-REPAIR-51253-REST-REMAINING.sim.test.ts',
    'src/ux-sim/sim-world/supervisors/nexus-port-31415-probe-rest-e1.ts',
    'src/ux-sim/sim-world/supervisors/nexus-port-31415-probe-rest-e1.sim.test.ts',
    'src/ux-sim/worlds/expect/supervisors/nexus-port-31415-probe-rest-e1.json',
  ].map(path => ({ path, removed: '0' }));
  const facts = { ...policy.proofOnly!, kinds: policy.systemLands!.kinds, names: ['NEXUS-PORT-31415-PROBE-REST-E1'], cells: [{ id: 'NEXUS-PORT-31415-PROBE-REST-E1', kind: 'code', owner: null }] };
  expect(proofOnly(files, { ...facts, body: '' })?.cell).toBe('NEXUS-PORT-31415-PROBE-REST-E1');
  expect(proofOnly(files, { ...facts, body: 'Changes: tests only — this scene verifies Nexus port-policy behavior without changing product code.' })).toBeNull();
});

test('the scene does not hardcode the daemon port even in comments', async () => {
  const source = await Bun.file(import.meta.path.replace('.sim.test.ts', '.ts')).text();
  expect(source).not.toContain('314' + '15');
});

test('Nexus port-policy E1 runs the shipped boot and remote-hand proof', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'nexus-port-e1-'));
  const events: unknown[] = [];
  const savedBase = process.env.ELANOUS_SIMKIT_PORT_BASE;
  const savedCount = process.env.ELANOUS_SIMKIT_PORT_COUNT;
  let isolation: Awaited<ReturnType<typeof allocateSimIsolation>> | undefined;
  try {
    isolation = await allocateSimIsolation(`nexus-e1-${process.pid}`, universeRoot, loadSimKitPolicy().isolation);
    process.env.ELANOUS_SIMKIT_PORT_BASE = String(isolation.ports[0]);
    process.env.ELANOUS_SIMKIT_PORT_COUNT = String(isolation.ports.length);
    const ctx = {
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event(_name: string, value: unknown) { events.push(value); } },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(2);
  } finally {
    isolation?.release();
    if (savedBase === undefined) delete process.env.ELANOUS_SIMKIT_PORT_BASE;
    else process.env.ELANOUS_SIMKIT_PORT_BASE = savedBase;
    if (savedCount === undefined) delete process.env.ELANOUS_SIMKIT_PORT_COUNT;
    else process.env.ELANOUS_SIMKIT_PORT_COUNT = savedCount;
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);

test('proof-only landing accepts the contract declaration wording', () => {
  const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  const files = [
    'src/ux-sim/sim-world/supervisors/nexus-port-31415-probe-rest-e1.ts',
    'src/ux-sim/sim-world/supervisors/nexus-port-31415-probe-rest-e1.sim.test.ts',
    'src/ux-sim/worlds/expect/supervisors/nexus-port-31415-probe-rest-e1.json',
  ].map(path => ({ path, removed: '0' }));
  const facts = { ...policy.proofOnly!, kinds: policy.systemLands!.kinds, names: ['NEXUS-PORT-31415-PROBE-REST-E1'], cells: [{ id: 'NEXUS-PORT-31415-PROBE-REST-E1', kind: 'code', owner: null }] };
  expect(proofOnly(files, { ...facts, body: 'Changes: tests only — this scene verifies Nexus port-policy behavior without changing product code.' })).toBeNull();
});

test('Nexus port policy keeps a test-state suffix out of production even without the caller flag', () => {
  const policy = loadNexusPortPolicy();
  const testRootPolicy = { ...policy, production: { ...policy.production, state_roots: ['~/.elanous-test'] } };
  expect(checkNexusPort({ stateDir: join('/home/op', '.elanous-test'), port: policy.production.nexus + 1, isTest: false }, testRootPolicy, '/home/op'))
    .toEqual({ kind: 'not-production' });
});
