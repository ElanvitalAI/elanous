import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimKit } from '../../simkit/run.js';
import type { SimWorldScenarioContext } from '../types.js';
import { relocatedBundlePolicy, simWorldScenarios } from './win-policy-path-baked.js';

const node = Bun.which('node');

test('SimKit measures the current desktop scene on seeds 1–3', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-win-policy-'));
  try {
    const result = await runSimKit({
      ref: 'desktop/WIN-POLICY-PATH-BAKED', seeds: [1, 2, 3], isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true }, parent,
      publish: () => null, sourceHead: null,
    });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.scenes).toEqual(['WIN-POLICY-PATH-BAKED']);
    expect(result.receipt.totals).toMatchObject({ runs: 3, pass: 3, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);

test.skipIf(!node)('WIN-POLICY-PATH-BAKED scene: relocated bundle policy · failed check row with «Fix»', async () => {
  const events: Array<{ name: string; data: unknown }> = [];
  const recorder = { event(name: string, data: unknown) { events.push({ name, data }); } } as SimWorldScenarioContext['recorder'];
  expect(await simWorldScenarios[0]!.run({
    world: 'desktop', scenarioId: 'WIN-POLICY-PATH-BAKED', engine: 'legacy', seed: 1,
    universeRoot: '', random: () => 0, device: () => { throw new Error('Unexpected device access'); }, readProduct: () => { throw new Error('Unexpected product read'); }, recorder,
  })).toEqual({ ok: true });
  expect(events).toEqual([{ name: 'desktop.win-policy-path', data: { bundle: ['deleted', 'planted', 'garbage'], plainNodeReadsFile: true, bakedFolder: true, failedChecks: 2, detects: 3 } }]);
});

test.skipIf(!node)('before the fix (0.4.17 getPolicy) the relocated bundle reads the baked path: ENOENT, or a planted policy', async () => {
  const before = join(resolve(import.meta.dir), 'win-policy-path-baked.before.fixture.cjs');
  const run = await relocatedBundlePolicy(node!, before);
  expect(run.deleted.status).not.toBe(0);
  expect(run.deleted.stderr).toContain('ENOENT');
  expect(run.planted.stdout).toContain('Planted'); // the old form read whatever sat at the baked path
});

test.skipIf(!node)('relocatedBundlePolicy works under a symlinked parent with an ancestor commonjs package.json', async () => {
  const host = mkdtempSync(join(tmpdir(), 'win-policy-edge-'));
  try {
    const realParent = join(host, 'real-parent');
    const linkParent = join(host, 'link-parent');
    mkdirSync(realParent, { recursive: true });
    writeFileSync(join(realParent, 'package.json'), '{"type":"commonjs"}\n');
    symlinkSync(realParent, linkParent, process.platform === 'win32' ? 'junction' : 'dir');

    const fixed = await relocatedBundlePolicy(node!, undefined, linkParent);
    expect(fixed.baked).toBe(true);
    expect(fixed.deleted.status).toBe(0);
    expect(fixed.deleted.stdout).toContain('System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe');

    const before = join(resolve(import.meta.dir), 'win-policy-path-baked.before.fixture.cjs');
    const oldRun = await relocatedBundlePolicy(node!, before, linkParent);
    expect(oldRun.baked).toBe(true);
    expect(oldRun.deleted.status).not.toBe(0);
    expect(oldRun.deleted.stderr).toContain('ENOENT');
    expect(oldRun.planted.status).toBe(0);
    expect(oldRun.planted.stdout).toContain('System32\\\\Planted\\\\powershell.exe');
  } finally {
    rmSync(host, { recursive: true, force: true });
  }
});
