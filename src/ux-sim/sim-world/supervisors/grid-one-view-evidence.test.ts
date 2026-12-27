import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { cloneForGridEvidence } from './grid-one-view-fixture.js';

// The mutation is confined to a clone, not the developer's checkout.
test('GRID-ONE-VIEW scene passes, detects a removed observation, and passes after restoration', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const temp = mkdtempSync(join(tmpdir(), 'grid-one-view-proof-'));
  const clone = join(temp, 'repo');
  try {
    cloneForGridEvidence(root, clone);
    symlinkSync(join(root, 'node_modules'), join(clone, 'node_modules'), 'dir');
    const scene = () => simCli(['sim', 'run', 'supervisors/GRID-ONE-VIEW', '--cell', 'GRID-ONE-VIEW'], { mode: 'spawn', cwd: clone, entrypoint: join(clone, 'bin/elanous.mjs'), injectTestFlag: false, allowPaths: [['sim', 'run']], timeoutMs: 180_000 });
    const green = await scene();
    expect(green.exitCode, green.stdout + green.stderr).toBe(0);
    expect(green.stdout).toContain('pass 5/5');
    const file = join(clone, 'src/kit/grid/captain-live.ts');
    const original = readFileSync(file, 'utf8');
    const observation = "    observe(group, 'running', 'a body is running on the captain');";
    expect(original.split(observation).length).toBe(2);
    writeFileSync(file, original.replace(observation, '    // Running observation removed for the red check.'));
    const red = await scene();
    expect(red.exitCode, red.stdout + red.stderr).toBe(1);
    expect(red.stdout).toContain('the captain placed the work');
    expect(red.stderr).toContain('legacy=regression graph=regression');
    writeFileSync(file, original);
    const restored = await scene();
    expect(restored.exitCode, restored.stdout + restored.stderr).toBe(0);
    expect(restored.stdout).toContain('pass 5/5');
    const carryFile = join(clone, 'src/kit/grid/carry.ts');
    const carry = readFileSync(carryFile, 'utf8');
    const recording = '(book.endMinutes ??= {})[String(book.turn ?? 1)] = end.minutes; p.save(book);';
    expect(carry.split(recording).length).toBe(2);
    writeFileSync(carryFile, carry.replace(recording, 'p.save(book);'));
    const missingMinutes = await scene();
    expect(missingMinutes.exitCode, missingMinutes.stdout + missingMinutes.stderr).toBe(1);
    expect(missingMinutes.stdout).toContain('repeated carry rounds do not duplicate captain minutes');
    expect(missingMinutes.stderr).toContain('legacy=regression graph=regression');
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}, 240_000);
