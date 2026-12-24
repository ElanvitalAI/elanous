import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { readTestResults } from './junit-report.js';

const cli = join(import.meta.dir, 'junit-report.ts');
test('reads actual Bun results and durations through the command', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quality-junit-'));
  try {
    const fixture = join(dir, 'sample.test.ts'), report = join(dir, 'report.xml');
    writeFileSync(fixture, "import {test,expect} from 'bun:test'; test('green',()=>expect(1).toBe(1)); test('red',()=>expect(1).toBe(2));\n");
    const run = spawnSync(process.execPath, ['test', fixture, '--reporter=junit', `--reporter-outfile=${report}`], { encoding: 'utf8' });
    expect(run.status).toBe(1);
    const rows = readTestResults(report);
    expect(rows.map(r => [r.name, r.result])).toEqual([['green', 'passed'], ['red', 'failed']]);
    expect(rows.every(r => Number.isFinite(r.seconds) && r.seconds >= 0)).toBe(true);
    const command = spawnSync(process.execPath, [cli, report], { encoding: 'utf8' });
    expect(command.status).toBe(0);
    expect(command.stdout).toContain(' > green\n');
    expect(command.stdout).toContain(' > red\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('refuses unreadable, malformed, empty and unmeasured reports', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quality-junit-'));
  try {
    expect(() => readTestResults(join(dir, 'missing'))).toThrow('Could not read test report');
    const report = join(dir, 'report.xml');
    for (const xml of ['<testsuites>', '<testsuites/>', '<testsuites><testsuite file="a"><testcase name="n"/></testsuite></testsuites>']) {
      writeFileSync(report, xml);
      expect(() => readTestResults(report)).toThrow();
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
