import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { WorldBridge, type WorldPorts } from '../browser-world/bridge.js';
import { parseWorldPolicy } from '../browser-world/policy.js';
import { getTestStateRoot, setTestStateRoot } from '../nexus/paths.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios as originalScenarios } from './sim-world/supervisors/actor-event-log-one.js';
import { simWorldScenarios } from './sim-world/supervisors/promise-kept-actor-event-log-one.js';
import { runSimWorlds } from './sim-world/kernel.js';

const id = 'PROMISE-KEPT-ACTOR-EVENT-LOG-ONE';
const modulePath = 'src/ux-sim/sim-world/supervisors/promise-kept-actor-event-log-one.ts';
const packPath = 'src/ux-sim/worlds/packs/supervisors/promise-kept-actor-event-log-one.yaml';
const expectPath = 'src/ux-sim/worlds/expect/supervisors/promise-kept-actor-event-log-one.json';
const repairedFiles = [
  'src/browser-world/bridge.ts',
  modulePath,
  expectPath,
] as const;

test('promise-kept actor event log repair has no merge markers and runs the original scene on both engines', async () => {
  for (const file of repairedFiles)
    expect(readFileSync(file, 'utf8')).not.toMatch(/^(<<<<<<<|=======|>>>>>>>)/m);

  expect(simWorldScenarios).toHaveLength(1);
  expect(simWorldScenarios[0]?.id).toBe(id);
  expect(simWorldScenarios[0]?.run).toBe(originalScenarios[0]?.run);
  expect(Bun.YAML.parse(readFileSync(packPath, 'utf8'))).toEqual({
    schema: 1,
    world: 'supervisors',
    scenarios: [{ id, module: modulePath }],
  });
  expect(JSON.parse(readFileSync(expectPath, 'utf8')).entries[`supervisors/${id}`]).toMatchObject({ expect: 'green', greenSince: id });

  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-58803-proof-'));
  try {
    const result = await runSimWorlds({
      stateRoot,
      runId: 'land-repair-58803-proof',
      worldId: 'supervisors',
      only: id,
      seed: 1,
      engine: 'both',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'],
      ['graph', 'green', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240000);

test('merged bridge preserves receipts when the actor log fails and resumes recording after recovery', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-58803-log-failure-'));
  const oldRoot = getTestStateRoot();
  const messages: string[] = [];
  try {
    setTestStateRoot(root);
    writeFileSync(join(root, 'nexus'), 'not a directory');
    const bridge = new WorldBridge({
      configDir: join(root, 'config'), home: root, policy: parseWorldPolicy(), surface: 'desktop',
      now: () => new Date('2026-12-25T01:00:00.000Z'), ports: {} as WorldPorts,
      log: line => messages.push(line),
    });
    const action = { action: 'click', url: 'https://example.invalid', title: 'Test', ok: true, result: 'clicked', ms: 1, run: 'run-1', actorId: 'actor-1' };
    const first = bridge.recordAction(action);
    const second = bridge.recordAction(action);
    expect(bridge.ledger.list().map(receipt => receipt.id)).toEqual([second.id, first.id]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain('the worker event log did not take this step:');

    unlinkSync(join(root, 'nexus'));
    const recovered = bridge.recordAction(action);
    const store = new WorkerRegistryStore(join(root, 'nexus', 'worker-registry.sqlite'));
    try {
      expect(store.eventsSince(0).map(event => [event.eventId, event.workerId, event.type])).toEqual([
        [recovered.id, 'actor-1', 'tool'],
      ]);
      expect(bridge.ledger.list().map(receipt => receipt.id)).toEqual([recovered.id, second.id, first.id]);
    } finally {
      store.close();
    }
  } finally {
    setTestStateRoot(oldRoot ?? null);
    rmSync(root, { recursive: true, force: true });
  }
});

test('merged original actor scene remains green independently of its promise-kept wrapper', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-repair-58803-original-'));
  try {
    const result = await runSimWorlds({
      stateRoot,
      runId: 'land-repair-58803-original',
      worldId: 'supervisors',
      only: 'ACTOR-EVENT-LOG-ONE',
      seed: 1,
      engine: 'both',
      isolate: 'inline',
      expectBaseFile: null,
    });
    expect(result.scenarios.map(row => [row.engine, row.expected, row.actual, row.verdict])).toEqual([
      ['legacy', 'green', 'pass', 'pass'],
      ['graph', 'green', 'pass', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240000);
