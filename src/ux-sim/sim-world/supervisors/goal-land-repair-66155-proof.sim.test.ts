import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './goal-land-repair-66155-proof.js';
import type { SimWorldScenarioContext } from '../types.js';

test('failed fetch keeps the configured names threshold and cleanup', async () => {
  expect(await simWorldScenarios[0]!.run({} as SimWorldScenarioContext)).toEqual({ ok: true });
});

test('proof terminates when git is a PATH-based wrapper', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-66155-wrapper-')), previous = process.env.PATH;
  const real = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
  try {
    writeFileSync(join(root, 'git'), `#!/bin/sh\nPATH=${'${PATH#*:}'} exec '${real}' "$@"\n`);
    chmodSync(join(root, 'git'), 0o755);
    process.env.PATH = `${root}:${previous}`;
    expect(await simWorldScenarios[0]!.run({} as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { process.env.PATH = previous; rmSync(root, { recursive: true, force: true }); }
});
