import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { livePoolGatePorts, podPoolGateLever, undoPoolGate, type PoolGatePorts } from '../../../kit/elan-organ/guardian-pod-pool-gate.js';
import { casUserConfigPath } from '../../../user-config/cas.js';
import { stagePoolWrite, poolSnapshot } from '../../../user-config/pool-writer.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const initial = 'base:1,a@alpha:3#reg,b@beta,c@gamma:0';
const down = 'base:1,a@alpha:0#reg,b@beta:0,c@gamma:0';
function world() {
  const root = mkdtempSync(join(tmpdir(), 'pool-proof-'));
  roots.push(root);
  const path = join(root, 'config.json');
  writeFileSync(path, JSON.stringify({ harness: { podPool: initial } }));
  const read = () => livePoolGatePorts(root, path).readSpec();
  const set = (next: string) => {
    expect(casUserConfigPath({ path, key: 'harness.podPool', expected: read(), next }).ok).toBe(true);
  };
  // Every tick reopens the live state, evaluator, writer ledger and config CAS.
  function tick(red: string[], unknown: string[] = [], inject?: (ports: PoolGatePorts) => void) {
    const ports = livePoolGatePorts(root, path);
    ports.card = () => true;
    ports.probe = (host, spec) => host && unknown.includes(host) ? null : {
      name: host ?? 'local', spec, registryOk: !host || !red.includes(host), imageTagPresent: true, credCall: 'ok',
    };
    inject?.(ports);
    const lever = podPoolGateLever(ports, new Date());
    lever.snapshot();
    return lever.pull({ record: () => true });
  }
  return { read, set, tick, path, root };
}

test('restart after config commit before state acknowledgement, partial GREEN, default cap and operator zero', () => {
  const w = world();
  expect(() => w.tick(['alpha', 'beta'], [], ports => {
    const cas = ports.casSpec;
    ports.casSpec = (...args) => {
      expect(cas(...args).wrote).toBe(true);
      throw new Error('power cut');
    };
  })).toThrow('power cut');
  expect(w.read()).toBe(down);
  expect(w.tick([], ['beta']).ok).toBe(true);
  expect(w.read()).toBe('base:1,a@alpha:3#reg,b@beta:0,c@gamma:0');
  expect(w.tick([]).ok).toBe(true);
  expect(w.read()).toBe(initial);
  w.set(initial.replace(':3', ':2'));
  w.tick(['alpha']);
  w.tick([]);
  expect(w.read()).toBe(initial.replace(':3', ':2'));
});

test('interrupted before config write, operator supplies identical zeros', () => {
  const w = world();
  expect(() => w.tick(['alpha', 'beta'], [], ports => {
    ports.casSpec = () => { throw new Error('before commit'); };
  })).toThrow('before commit');
  w.set(down);
  expect(w.tick([]).ok).toBe(false);
  expect(w.read()).toBe(down);
});

test('same-value writer between GREEN and CAS defeats restore and stale undo', () => {
  const w = world();
  w.tick(['alpha', 'beta']);
  const ports = livePoolGatePorts(w.root, w.path);
  const gateId = ports.ownership!(down).row!.id;
  const result = w.tick([], [], p => {
    const cas = p.casSpec;
    p.casSpec = (...args) => { w.set(down); return cas(...args); };
  });
  expect(result.why).toContain('pool writer changed');
  expect(undoPoolGate(ports, { before: initial, wrote: down, gateId }).ok).toBe(false);
  expect(w.tick([]).ok).toBe(false);
  expect(w.read()).toBe(down);
});

test('whole-file replacement with identical contents invalidates ownership', () => {
  const w = world();
  w.tick(['alpha', 'beta']);
  writeFileSync(w.path + '.other', readFileSync(w.path));
  renameSync(w.path + '.other', w.path);
  expect(w.tick([]).ok).toBe(false);
  expect(w.read()).toBe(down);
});

test('unrelated CAS preserves the committed exclusion across a staged but unpublished write', () => {
  const w = world();
  w.tick(['alpha', 'beta']);
  expect(casUserConfigPath({ path: w.path, key: 'harness.repo', expected: undefined, next: 'example' }).ok).toBe(true);
  const pending = w.path + '.pending';
  writeFileSync(pending, readFileSync(w.path));
  stagePoolWrite(w.path, pending, poolSnapshot(w.path, down), { id: 'pending', writer: 'other', spec: down, caps: {} });
  expect(w.tick([]).ok).toBe(true);
  expect(w.read()).toBe(initial);
});

test('lost ledger leaves historical caps powerless even during another RED write', () => {
  const w = world();
  w.tick(['alpha']);
  writeFileSync(w.path + '.pod-pool-writers.json', '{');
  expect(w.tick(['beta']).ok).toBe(true);
  expect(w.read()).toBe(down);
  expect(w.tick([]).ok).toBe(true);
  expect(w.read()).toBe('base:1,a@alpha:0#reg,b@beta,c@gamma:0');
});
