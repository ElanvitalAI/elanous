import { JSDOM } from 'jsdom';
import { expect, test } from 'bun:test';
import { pickPrTarget } from './win-receipt-runner-target.js';
import { parseEvidence, runnerPolicy } from './win-receipt-runner.js';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exerciseRunner, isMainArchive } from '../ux-sim/sim-world/land/win-receipt-auto-runner.js';
import { loadHostTagSchema, matchesSelector, tagError } from '../kit/resource-facts/host-tags.js';

test('fake scp recognizes main.tar with either path separator', () => {
  expect(isMainArchive('C:\\Temp\\main.tar')).toBe(true);
  expect(isMainArchive('/tmp/main.tar')).toBe(true);
  expect(isMainArchive('C:\\Temp\\domain.tar')).toBe(false);
});

test('HOST-HEALTH-WINDOWS-PROBE A5: the runner picks role:win-test · a role:win-test Windows host is no gate-review-hand candidate', () => {
  const p = runnerPolicy();
  expect(p.host_role).toBe('win-test');
  const schema = loadHostTagSchema();
  expect(tagError('role:win-test', schema)).toBeNull();
  const win = { host: 'winsim', state: 'active', registryHealth: 'ready', tags: [p.host_tag, 'role:' + p.host_role] };
  expect(matchesSelector(win, schema.topics['gate-review-hand']!.select, schema)).toBe(false);
  // the old shape (role:test) would have put the Windows host in pregate · test-run · review — the reason for the split
  expect(matchesSelector({ ...win, tags: [p.host_tag, 'role:test'] }, schema.topics['gate-review-hand']!.select, schema)).toBe(true);
});

test('pass requires measured counts and every selected scene green', () => {
  expect(parseEvidence('{"pass":3,"fail":0,"green":1,"red":0}', true, 1)).toEqual({
    result: 'pass', summary: '3 pass · 0 fail · 장면 1 GREEN',
  });
  expect(parseEvidence('{"pass":3,"fail":0,"green":0,"red":1}', true, 1)?.result).toBe('fail');
  expect(parseEvidence('{"pass":3,"fail":0,"green":0,"red":0}', true, 1)).toBeNull();
  expect(parseEvidence('{"pass":0,"fail":0,"green":0,"red":0}', true, 0)).toBeNull();
  expect(parseEvidence('ssh failed', true, 0)).toBeNull();
});

// Bun 1.4.2 repeats @file on describe suites. Evaluate the generated PowerShell
// selectors against the report so a nested case counts exactly once for its file.
const junit = `<testsuites name="bun test" tests="2" failures="0" skipped="1">
  <testsuite name="src/platform/win-device.test.ts" file="src/platform/win-device.test.ts" tests="1" skipped="0">
    <testsuite name="grp" file="src/platform/win-device.test.ts" line="1" tests="1" skipped="0">
      <testcase name="ok" classname="grp" file="src/platform/win-device.test.ts" assertions="0" />
    </testsuite>
  </testsuite>
  <testsuite name="src/platform/win-extra-0.test.ts" file="src/platform/win-extra-0.test.ts" tests="1" skipped="1">
    <testsuite name="grp" file="src/platform/win-extra-0.test.ts" line="1" tests="1" skipped="1">
      <testcase name="ok" classname="grp" file="src/platform/win-extra-0.test.ts" assertions="0"><skipped /></testcase>
    </testsuite>
  </testsuite>
</testsuites>`;

test("describe-only file earns a pass receipt and all-skipped describe stays uncovered", async () => {
  const root = mkdtempSync(join(tmpdir(), 'win-runner-'));
  const { document, XPathResult } = new JSDOM(junit, { contentType: 'text/xml' }).window;
  const measured = new Map<string, number>();
  try {
    const result = await exerciseRunner(root, (script, file) => {
      const suites = script.match(/\$report\.SelectNodes\('([^']+)'\)/)![1];
      const cases = script.match(/\$suite\.SelectNodes\('([^']+)'\)/)![1];
      const files = document.evaluate(suites, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE);
      let count = 0;
      for (let i = 0; i < files.snapshotLength; i++) {
        const suite = files.snapshotItem(i) as Element;
        if (suite.getAttribute('file') !== file) continue;
        count += document.evaluate(cases, suite, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE).snapshotLength;
      }
      measured.set(file, count);
      return count;
    });
    expect(measured.get('src/platform/win-device.test.ts')).toBe(1);
    expect(measured.get('src/platform/win-extra-0.test.ts')).toBe(0);
    expect(result).toEqual({ cleanups: 5, transfers: 5, locked: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, runnerPolicy().timeout_sec * 1000);

test('a PR can print passing counts and green JSON then exit zero without a JUnit testcase', () => {
  const root = mkdtempSync(join(tmpdir(), 'win-forged-'));
  try {
    writeFileSync(join(root, 'forged.test.ts'), `
      console.log('99 pass');
      console.log('0 fail');
      console.log(JSON.stringify({ verdict: 'green', totals: { runs: 1 } }));
      process.exit(0);
    `);
    const xml = join(root, 'report.xml');
    const result = spawnSync(process.execPath, ['test', '--reporter=junit', '--reporter-outfile=' + xml, './forged.test.ts'],
      { cwd: root, encoding: 'utf8' });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('99 pass');
    expect(result.stdout).toContain('"verdict":"green"');
    expect(existsSync(xml)).toBe(false);
    expect(parseEvidence(result.stdout, true, 1)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('PR routing applies the supplied policy to both sensitivity and host eligibility', () => {
  const p = runnerPolicy();
  const policy = { ...p, host_role: p.prl.vm_tag, prl: { ...p.prl, x64_sensitive: { paths: [], labels: [p.host_role], markers: [] } } };
  const pr = { title: '', files: [], labels: [p.host_role] };
  const host = { host: p.host_role, tags: [p.host_tag, 'role:' + policy.host_role], roles: [], health: 'healthy' as const,
    hq: false, paid: false, paidApproved: false };
  expect(pickPrTarget([host], policy, pr)).toEqual({ reason: 'x64-wait' });
  expect(pickPrTarget([host], policy, { ...pr, labels: [] })).toEqual({ kind: 'ssh', host: host.host, arch: null });
});
