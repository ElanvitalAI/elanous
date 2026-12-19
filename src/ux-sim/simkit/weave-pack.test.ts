import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../in-process-cli.js';
import { exportWeavePack, readWeavePack } from './weave-pack.js';

const { yaml, assumptions } = readWeavePack(join(import.meta.dir, '../worlds/packs/graph/weave-play-set.yaml'));

test('market export rejects invalid sets before writing and never replaces a pack', () => {
  const root = mkdtempSync(join(tmpdir(), 'weave-export-'));
  try {
    expect(() => exportWeavePack(root, yaml, assumptions, 'absent')).toThrow('not found');
    expect(() => exportWeavePack(root, yaml, { ...assumptions, graph: 'other' })).toThrow('different graph');
    expect(() => exportWeavePack(root, yaml, { ...assumptions, sets: [{ name: 'low-stock', vars: { missing: {} } }] })).toThrow('unknown-node');
    expect(readdirSync(root)).toEqual([]);
    const file = exportWeavePack(root, yaml, assumptions);
    expect(() => exportWeavePack(root, yaml, assumptions)).toThrow('EEXIST');
    expect(readWeavePack(file).assumptions.sets).toEqual([{ name: 'low-stock', trigger: { queue: 'ready' },
      llm: 'stub', stubs: { 'supply-watermark': { result: { pin: 'READY-1' } } } }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('eln sim run accepts the exported pack path in an isolated test instance', async () => {
  const root = mkdtempSync(join(tmpdir(), 'weave-export-cli-'));
  try {
    const file = exportWeavePack(root, yaml, assumptions);
    const cli = await simCli(['sim', 'run', file, '--engine', 'graph', '--seeds', '1', '--json'], {
      mode: 'spawn', allowPaths: [['sim', 'run']], stateRoot: join(root, 'state'), configRoot: join(root, 'config'),
    });
    expect(cli.exitCode).toBe(0);
    expect(JSON.parse(cli.stdout)).toMatchObject({ verdict: 'green', world: 'graph', scenes: ['WEAVE-PLAY-SET'],
      totals: { pass: 1, failures: 0, metrics: { outputs: 1, calls: 2, live: 0, costUsd: 0 } } });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);
