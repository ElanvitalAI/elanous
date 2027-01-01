import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerGraphCommands } from './graph-cli.js';
import {
  getActiveGraphVersion,
  loadGraphPublishPolicy,
  parseGraphPublishPolicy,
  publishGraphVersion,
  readGraphPublishLedger,
  rollbackGraphVersion,
  rollbackOperationsGraphsFromWeave,
  switchOperationsGraphsToWeave,
} from './graph-publish.js';

function sampleGraphYaml(id: string, version: string, purpose: string): string {
  return [
    'apiVersion: elanous.dev/graph/v2',
    'graph:',
    `  id: ${id}`,
    `  version: "${version}"`,
    '  layer: flow',
    `  purpose: "${purpose}"`,
    'entry: start',
    'nodes:',
    '  - id: start',
    '    type: gate',
    'edges:',
    '  - from: start',
    '    on: outcome',
    '    map:',
    '      ok: done',
    '      failed: failed',
    'terminal: [done, failed]',
    '',
  ].join('\n');
}

describe('GRAPH-PUBLISH-ROLLBACK (src/graph-runner/graph-publish.ts)', () => {
  test('loads declarative YAML policy and rejects invalid policy shapes', () => {
    const policy = loadGraphPublishPolicy();
    expect(policy.ledgerSubdir).toBe('graph-publish');
    expect(policy.requireLoweringClean).toBe(true);
    expect(() => parseGraphPublishPolicy(null)).toThrow();
  });

  test('publishes versions, tracks active pointer, rolls back with SHA verification, and records full ledger', () => {
    const root = mkdtempSync(join(tmpdir(), 'graph-pub-'));
    try {
      const v1Path = join(root, 'demo-v1.yaml');
      const v2Path = join(root, 'demo-v2.yaml');
      writeFileSync(v1Path, sampleGraphYaml('demo-flow', '1.0.0', 'first release'), 'utf8');
      writeFileSync(v2Path, sampleGraphYaml('demo-flow', '2.0.0', 'second release'), 'utf8');

      const pub1 = publishGraphVersion({ graphFile: v1Path, root, actor: 'tester', reason: 'initial' });
      expect(pub1.ok).toBe(true);
      if (!pub1.ok) return;
      expect(pub1.active.activeVersion).toBe('1.0.0');
      expect(pub1.active.previousVersion).toBeNull();

      // Republishing same version with different content fails closed (immutability).
      const conflictPath = join(root, 'demo-v1-conflict.yaml');
      writeFileSync(conflictPath, sampleGraphYaml('demo-flow', '1.0.0', 'tampered release'), 'utf8');
      const conflict = publishGraphVersion({ graphFile: conflictPath, root });
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) expect(conflict.error).toBe('version_conflict');

      const pub2 = publishGraphVersion({ graphFile: v2Path, root, actor: 'tester', reason: 'upgrade' });
      expect(pub2.ok).toBe(true);
      if (!pub2.ok) return;
      expect(pub2.active.activeVersion).toBe('2.0.0');
      expect(pub2.active.previousVersion).toBe('1.0.0');

      const rb = rollbackGraphVersion({ graphId: 'demo-flow', root, actor: 'tester', reason: 'revert regression' });
      expect(rb.ok).toBe(true);
      if (!rb.ok) return;
      expect(rb.active.activeVersion).toBe('1.0.0');
      expect(rb.active.previousVersion).toBe('2.0.0');
      expect(getActiveGraphVersion('demo-flow', root)?.activeVersion).toBe('1.0.0');

      const ledger = readGraphPublishLedger(root, 'demo-flow');
      expect(ledger.map((e) => `${e.action}:${e.version}`)).toEqual([
        'publish:1.0.0',
        'publish:2.0.0',
        'rollback:1.0.0',
      ]);

      // Tampering with snapshot on disk fails closed on rollback.
      writeFileSync(pub2.active.snapshotPath, '# tampered\n', 'utf8');
      const tampered = rollbackGraphVersion({ graphId: 'demo-flow', toVersion: '2.0.0', root });
      expect(tampered.ok).toBe(false);
      if (!tampered.ok) expect(tampered.error).toBe('snapshot_integrity_mismatch');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('refuses to republish a corrupted existing snapshot', () => {
    const root = mkdtempSync(join(tmpdir(), 'graph-pub-integrity-'));
    try {
      const file = join(root, 'graph.yaml');
      writeFileSync(file, sampleGraphYaml('integrity-flow', '1.0.0', 'original'));
      const first = publishGraphVersion({ graphFile: file, root });
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      writeFileSync(first.active.snapshotPath, 'corrupted');
      const retry = publishGraphVersion({ graphFile: file, root });
      expect(retry.ok).toBe(false);
      if (!retry.ok) expect(retry.error).toBe('snapshot_integrity_mismatch');
      expect(readGraphPublishLedger(root, 'integrity-flow')).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('fails closed when the active store is not an object', () => {
    const root = mkdtempSync(join(tmpdir(), 'graph-pub-bad-store-'));
    try {
      const file = join(root, 'graph.yaml');
      writeFileSync(file, sampleGraphYaml('integrity-flow', '1.0.0', 'original'));
      expect(publishGraphVersion({ graphFile: file, root }).ok).toBe(true);
      writeFileSync(join(root, 'graph-publish', loadGraphPublishPolicy().activeFile), '[]\n');
      expect(() => getActiveGraphVersion('integrity-flow', root)).toThrow('invalid graph active store');
      expect(() => publishGraphVersion({ graphFile: file, root })).toThrow('invalid graph active store');
      expect(() => rollbackGraphVersion({ graphId: 'integrity-flow', root })).toThrow('invalid graph active store');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('wires publish, rollback, and active commands on registerGraphCommands', () => {
    const program = new Command();
    registerGraphCommands(program, { root: join(tmpdir(), 'graph-cli-wiring-test') });
    const graphCmd = program.commands.find((c) => c.name() === 'graph');
    const names = graphCmd?.commands.map((c) => c.name()) ?? [];
    expect(names).toContain('publish');
    expect(names).toContain('rollback');
    expect(names).toContain('active');
  });
});

test('switches the whole operations inventory and restores it from one manifest', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-weave-switch-'));
  try {
    const alpha = join(root, 'alpha.yaml');
    const bravo = join(root, 'bravo.yaml');
    writeFileSync(alpha, sampleGraphYaml('alpha', '1.0.0', 'alpha'));
    writeFileSync(bravo, sampleGraphYaml('bravo', '1.0.0', 'bravo'));
    const before = [readFileSync(alpha, 'utf8'), readFileSync(bravo, 'utf8')];
    const result = switchOperationsGraphsToWeave({
      files: [alpha, bravo],
      root,
      check: files => files.map(file => ({ file, status: 'same' })),
      convert: file => readFileSync(file, 'utf8'),
    });
    expect(result.ok).toBe(true);
    expect(existsSync(alpha)).toBe(false);
    expect(existsSync(bravo)).toBe(false);
    expect(existsSync(join(root, 'alpha.weave.yaml'))).toBe(true);
    expect(existsSync(join(root, 'bravo.weave.yaml'))).toBe(true);
    expect(rollbackOperationsGraphsFromWeave({ root }).ok).toBe(true);
    expect(readFileSync(alpha, 'utf8')).toBe(before[0]);
    expect(readFileSync(bravo, 'utf8')).toBe(before[1]);
    expect(existsSync(join(root, 'alpha.weave.yaml'))).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
