import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canaryPolicy } from '../kit/pr-steward/fleet-canary.js';
import { markingTest, testMark } from './fleet-canary.js';

// 12-23, build 30508449: no subagent could write a temporary file, and the canary of that build was green.
test('CANARY-SUBAGENT-RUNS-A-TEST: the mark is there only after a run that could use a temporary folder', () => {
  const dir = mkdtempSync(join(tmpdir(), 'canary-mark-')), file = '.fleet-canary/probe.txt';
  try {
    mkdirSync(join(dir, '.fleet-canary'));
    writeFileSync(join(dir, file), 'pending\n');
    writeFileSync(join(dir, file + '.test.js'), markingTest('abc-3', file));
    const run = (tmp: string) => spawnSync(process.execPath, ['test', './' + file + '.test.js'], { cwd: dir, env: { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp } }).status;
    expect(run(join(dir, 'not-there'))).not.toBe(0);
    expect(readFileSync(join(dir, file), 'utf8')).toBe('pending\n');
    expect(run(tmpdir())).toBe(0);
    expect(readFileSync(join(dir, file), 'utf8')).toBe(testMark('abc-3') + '\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
  expect(canaryPolicy().goals.map(g => g.body)).toEqual([undefined, undefined, 'subagent']);
});
