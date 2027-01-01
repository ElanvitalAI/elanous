import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { runSimKit } from '../../simkit/run.js';
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spotCatchupFixture } from '../../../res-graphs/spot-catchup.fixture.js';

test('spot catch-up resumes after interrupted native install', async () => {
  const result = await runSimKit({ ref: 'supervisors/MAIN-RED-WAVE-662', seeds: [1], engine: 'both', isolate: 'inline' });
  expect(result.receipt.totals.runs).toBe(1);
  expect(result.receipt.verdict, result.receipt.why.join(' ')).toBe('green');
  expect(result.receipt.totals.pass).toBe(result.receipt.totals.runs);
}, 120_000);

test('spot catch-up resumes in a fixture home containing spaces', async () => {
  const home = mkdtempSync(join(tmpdir(), 'spot fixture '));
  try {
    const { run } = spotCatchupFixture(home);
    const interrupt = join(home, 'interrupt');
    writeFileSync(interrupt, '');
    const first = await run();
    expect(first.status).toBe(1);
    unlinkSync(interrupt);
    const resumed = await run();
    expect(resumed.status, resumed.stderr).toBe(0);
    expect(readFileSync(join(home, 'fleet-adds'), 'utf8')).toBe('add\n');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}, 120_000);

test('spot catch-up fixture works when the test runs outside the checkout', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'spot-cwd-'));
  try {
    const result = spawnSync(process.execPath, ['test', import.meta.path, '-t', 'spot catch-up resumes in a fixture home containing spaces'], {
      cwd, encoding: 'utf8', timeout: 120_000, // 출처: #49105 child test's 120-second limit
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('1 pass');
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 130_000);
