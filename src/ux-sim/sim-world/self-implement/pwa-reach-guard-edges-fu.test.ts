import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { bundledPwaSrcImports } from '../../../self-implement/pwa-import-graph.js';
import { simCli } from '../../in-process-cli.js';
import { loadSimKitPolicy } from '../../simkit/policy.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { createReachFixture, inspectReachGuard } from './pwa-reach-guard-edges-fu.js';

const packRoot = resolve(import.meta.dir, '../../worlds');

test('real guard follows side effects and relative transitive devices but not unreachable devices', () => {
  const root = mkdtempSync(join(tmpdir(), 'pwa-reach-'));
  try {
    createReachFixture(root);
    expect(inspectReachGuard(root)).toEqual(['src/device.ts → ./bad-device.js', 'src/side.ts → ./bad-side.js']);
    expect(bundledPwaSrcImports(root)).toContainEqual({ file: 'src/direct.ts', specifier: './side' });
    writeFileSync(join(root, 'src/side.ts'), "import type { X } from './bad-side.js';\nexport const value = 1;");
    writeFileSync(join(root, 'src/device.ts'), 'export const value = 1;');
    expect(inspectReachGuard(root)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('direct relative device import is reached; type-position imports are not value edges', () => {
  const root = mkdtempSync(join(tmpdir(), 'pwa-reach-direct-'));
  try {
    createReachFixture(root);
    writeFileSync(join(root, 'apps/pwa/src/test-devices/device.ts'), "import { value } from '../../../../src/device';");
    writeFileSync(join(root, 'src/side.ts'), "type Only = import('./bad-side.js').X;\nimport type { X } from './bad-side.js';\nexport const value = 1;");
    expect(inspectReachGuard(root)).toEqual(['src/device.ts → ./bad-device.js']);
    writeFileSync(join(root, 'src/device.ts'), "import { value } from './bad-device.js';\nexport { value };");
    expect(inspectReachGuard(root)).toEqual(['src/device.ts → ./bad-device.js']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const seed of [1, 2, 3]) {
  test(`isolated scene seed ${seed}`, async () => {
    const runDir = mkdtempSync(join(tmpdir(), 'pwa-reach-sim-'));
    try {
      const out = await runSimWorldPackInProcess({ world: 'self-implement', packRoot, only: 'PWA-REACH-GUARD-EDGES-FU', seed, engine: 'both', expectFile: join(packRoot, 'expect/self-implement/pwa-reach-guard-edges-fu.json'), expectBaseFile: null, runDir });
      expect(out.rows.map((row) => `${row.engine}:${row.actual}:${row.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
    } finally { rmSync(runDir, { recursive: true, force: true }); }
  });
}

test('tree CLI executes the synthetic scene in an isolated config universe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pwa-reach-cli-'));
  try {
    const runId = 'pwa-reach-guard-edges-fu';
    const result = await simCli(['sim', 'world', 'run', 'self-implement', '--only', 'PWA-REACH-GUARD-EDGES-FU', '--engine', 'both', '--seed', '1', '--run-id', runId],
      { mode: 'spawn', stateRoot: root, allowPaths: [['sim', 'world', 'run']] });
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    const summary = JSON.parse(readFileSync(join(root, 'sim-world', runId, 'summary.json'), 'utf8'));
    expect(summary.scenarios.map((row: { verdict: string }) => row.verdict)).toEqual(['pass', 'pass']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, loadSimKitPolicy().run.wallBudgetMs);
