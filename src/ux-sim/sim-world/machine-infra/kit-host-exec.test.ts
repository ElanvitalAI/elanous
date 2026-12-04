import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as childProcess from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { runSimWorldPackInProcess } from '../kernel.js';
import * as meshScene from './kit-host-exec.js';
import { execOnHost } from '../../../kit/host-exec/index.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const PACK_ROOT = join(import.meta.dir, '..', '..', 'worlds');
const EXPECT_FILE = join(PACK_ROOT, 'expect', 'machine-infra.json');
// 출처: graphs/policies/kit-host-exec.yaml — the fixture transport ignores the bounds, so the test passes the declared defaults.
const HOST_EXEC_POLICY = parseYaml(readFileSync(join(import.meta.dir, '..', '..', '..', '..', 'graphs', 'policies', 'kit-host-exec.yaml'), 'utf8')) as { exec_timeout_ms: number; connect_timeout_sec: number };
const TRANSPORT_BOUNDS = { timeoutMs: HOST_EXEC_POLICY.exec_timeout_ms, connectTimeoutSec: HOST_EXEC_POLICY.connect_timeout_sec };

describe('KIT-HOST-EXEC sim-world conformance', () => {
  test('four-host fixture reproduces one missing peer key and one stale address without real-host execution', () => {
    const spawn = spyOn(childProcess, 'spawnSync').mockImplementation(() => { throw new Error('real execution forbidden'); });
    try {
      expect(meshScene.simWorldScenarios.map(scene => scene.id)).toContain('WORKER-HOST-SSH-MESH-FIXTURE');
      expect(typeof meshScene.createMeshFixture).toBe('function');
      const fixture = meshScene.createMeshFixture();
      expect(fixture.hosts).toHaveLength(4);
    expect(fixture.peers.filter(peer => peer.key === null).map(peer => peer.host)).toEqual(['host-c']);
    expect(fixture.peers.filter(peer => peer.address !== peer.expectedAddress).map(peer => [peer.host, peer.address, peer.expectedAddress])).toEqual([['host-c', '192.0.2.99', '192.0.2.3']]);
    const run = (host: string, command: string) => execOnHost({ host, command, allowUnroutedHost: true }, { transport: fixture.transport });
    expect(fixture.hosts.map(host => run(host, 'mesh-check').stdout)).toEqual(['mesh ok', 'missing peer key: host-c', 'stale address: 192.0.2.99', 'mesh ok']);
    expect(fixture.calls).toEqual(fixture.hosts.map(host => ({ host, command: 'mesh-check' })));
    fixture.peers[2]!.key = 'key-c';
    fixture.peers[2]!.address = '192.0.2.3';
    expect(run('host-b', 'mesh-check').stdout).toBe('mesh ok');
    expect(run('host-c', 'mesh-check').stdout).toBe('mesh ok');
    expect(() => fixture.transport({ host: 'unknown', command: 'mesh-check', ...TRANSPORT_BOUNDS, sshArgs: [] })).toThrow('unregistered host or command');
    expect(() => fixture.transport({ host: 'host-a', command: 'unknown', ...TRANSPORT_BOUNDS, sshArgs: [] })).toThrow('unregistered host or command');
    fixture.peers[2]!.address = '203.0.113.250';
    expect(() => fixture.transport({ host: 'host-c', command: 'mesh-check', ...TRANSPORT_BOUNDS, sshArgs: [] })).toThrow('unregistered address');
    expect(spawn).not.toHaveBeenCalled();
    } finally { spawn.mockRestore(); }
  });
  test('mesh scene runs with both engines across seeds 1–5 in an isolated pack', async () => {
    const spawn = spyOn(childProcess, 'spawnSync').mockImplementation(() => { throw new Error('real execution forbidden'); });
    try {
    const root = mkdtempSync(join(tmpdir(), 'mesh-scene-'));
    temps.push(root);
    writeFileSync(join(root, 'sim-world-machine-infra.yaml'), 'schema: 1\nworld: machine-infra\nscenarios:\n  - id: WORKER-HOST-SSH-MESH-FIXTURE\n    module: src/ux-sim/sim-world/machine-infra/kit-host-exec.ts\n');
    const expectFile = join(root, 'expect.json');
    writeFileSync(expectFile, JSON.stringify({ schema: 1, entries: { 'machine-infra/WORKER-HOST-SSH-MESH-FIXTURE': { expect: 'green', reason: 'isolated mesh fixture', greenSince: '2026-12-04' } } }));
    for (const seed of [1, 2, 3, 4, 5]) {
      const out = await runSimWorldPackInProcess({ world: 'machine-infra', packRoot: root, only: 'WORKER-HOST-SSH-MESH-FIXTURE', seed, engine: 'both', expectFile, expectBaseFile: null, runDir: join(root, `s${seed}`) });
      expect(out.rows.map(row => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
    }
    expect(spawn).not.toHaveBeenCalled();
    } finally { spawn.mockRestore(); }
  });
  test('KIT-HOST-EXEC-RECEIPTS passes across seeds 1–5 and both engines with replay equality', async () => {
    const runRoot = mkdtempSync(join(tmpdir(), 'kit-host-exec-sim-'));
    temps.push(runRoot);
    for (const seed of [1, 2, 3, 4, 5]) { // 출처: 내부 문서 `RFC-ONE-RUNTIME` (5-seed sim requirement)
      const out = await runSimWorldPackInProcess({
        world: 'machine-infra',
        packRoot: PACK_ROOT,
        only: 'KIT-HOST-EXEC-RECEIPTS',
        seed,
        engine: 'both',
        expectFile: EXPECT_FILE,
        expectBaseFile: null,
        runDir: join(runRoot, `s${seed}`),
      });
      expect(out.rows).toHaveLength(2); // 출처: 내부 문서 `RFC-ONE-RUNTIME` (legacy + graph)
      expect(out.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual([
        'legacy:pass:pass',
        'graph:pass:pass',
      ]);
    }
  });

  test('KIT-HOST-EXEC-RECEIPTS is registered green in sim-world-machine-infra.yaml and expect/machine-infra.json', () => {
    const packYaml = readFileSync(join(PACK_ROOT, 'sim-world-machine-infra.yaml'), 'utf8');
    expect(packYaml).toContain('KIT-HOST-EXEC-RECEIPTS');
    const exp = JSON.parse(readFileSync(EXPECT_FILE, 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['machine-infra/KIT-HOST-EXEC-RECEIPTS']?.expect).toBe('green');
  });
});
