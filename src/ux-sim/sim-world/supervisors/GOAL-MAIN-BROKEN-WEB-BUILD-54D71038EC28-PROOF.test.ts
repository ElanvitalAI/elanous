import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { stageInstalledDependencies } from './GOAL-MAIN-BROKEN-WEB-BUILD-54D71038EC28-PROOF.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readSimWorldExpectTable } from '../expect-load.js';
import { loadSimWorldPack, runSimWorlds, SIM_WORLD_PACK_ROOT } from '../kernel.js';

const id = 'GOAL-MAIN-BROKEN-WEB-BUILD-54D71038EC28-PROOF';

test('stages installed dependencies without changing the shared tree', () => {
  const root = mkdtempSync(join(tmpdir(), 'web-build-copy-'));
  try {
    const source = join(root, 'source');
    const link = join(root, 'installed');
    const copy = join(root, 'copy');
    mkdirSync(source);
    writeFileSync(join(source, 'package.json'), 'original');
    symlinkSync('package.json', join(source, 'package-link'));
    symlinkSync(source, link, 'dir');
    chmodSync(source, 0o500);
    stageInstalledDependencies(link, copy);
    writeFileSync(join(copy, 'package.json'), 'changed');
    expect(readFileSync(join(source, 'package.json'), 'utf8')).toBe('original');
    expect(readlinkSync(join(copy, 'package-link'))).toBe('package.json');
    expect(statSync(source).mode & 0o777).toBe(0o500);
    stageInstalledDependencies(join(root, 'missing'), join(root, 'absent'));
    expect(existsSync(join(root, 'absent'))).toBe(false);
  } finally { chmodSync(join(root, 'source'), 0o700); rmSync(root, { recursive: true, force: true }); }
});

test('web build proof is registered and runs the real frozen-lockfile build', async () => {
  expect(loadSimWorldPack('supervisors', SIM_WORLD_PACK_ROOT).scenarios.some(s => s.id === id)).toBe(true);
  expect(readSimWorldExpectTable(join(import.meta.dir, '../../worlds/sim-world-expect.json')).entries[`supervisors/${id}`]?.expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'web-build-54d7-proof-'));
  try {
    const result = await runSimWorlds({
      worldId: 'supervisors',
      only: id,
      engine: 'legacy',
      seed: 1,
      stateRoot: root,
      runId: 'proof',
      expectBaseFile: null,
      isolate: 'inline',
    });
    expect(result.scenarios.map(s => ({ actual: s.actual, verdict: s.verdict }))).toEqual([
      { actual: 'pass', verdict: 'pass' },
    ]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 720_000);
