import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REMAINING_NEEDS_WSL, verifyNativeCaps } from '../ux-sim/sim-world/desktop/win-caps-unlock.js';
import { detectWinNativeMode, needsWslRoutes, winNativeCaps } from './win-native-caps.js';

test('loads the capability ledger and gates its WSL routes', () => {
  const caps = winNativeCaps();
  expect(caps).toHaveLength(18);
  verifyNativeCaps(caps);
  expect(needsWslRoutes(caps)).toEqual([]);
  expect(caps.find((row) => row.id === 'harness')).toMatchObject({ status: 'ok', scene: 'WIN-MISSION-NATIVE' });
  expect(caps.find((row) => row.id === 'browser')).toMatchObject({ status: 'ok', scene: 'WIN-NATIVE-BROWSER', unlock: '0.4.20' });
  expect(needsWslRoutes([{ ...caps[0]!, status: 'needs-wsl', routes: ['/fixture'] }])).toEqual(['/fixture']);
});

for (const id of ['browser', 'remote-federation']) {
  test(`rejects ${id} reverting to needs-wsl (expected ${REMAINING_NEEDS_WSL.length} remaining)`, () => {
    const caps = winNativeCaps();
    expect(() => verifyNativeCaps(caps.map(row => row.id === id
      ? { ...row, status: 'needs-wsl' } : row))).toThrow(/remaining needs-wsl/);
  });
}

const row = '  - { id: fixture, status: ok, evidence: measured, scene: FIXTURE, unlock: "0.4.16" }';
const fixture = (...rows: string[]) => ({ readFile: () => [
  'max_file_bytes: 512', 'max_rows: 2', 'max_string_length: 32', 'max_paths_per_row: 1',
  'version: 1', 'capabilities:', ...rows,
].join('\n') });

test('rejects unknown status, blank evidence and duplicate IDs with row names', () => {
  expect(() => winNativeCaps(fixture(row.replace('status: ok', 'status: unknown')))).toThrow('fixture: unknown status unknown');
  expect(() => winNativeCaps(fixture(row.replace('evidence: measured', 'evidence: " "')))).toThrow('fixture: invalid evidence');
  expect(() => winNativeCaps(fixture(row, row))).toThrow('fixture: duplicate id');
});

test('recognizes the daemon reason environment only on Windows', () => {
  const env = { ...process.env, ELANOUS_WINDOWS_LIMITED_REASONS: 'policy' };
  expect(detectWinNativeMode({ platform: 'win32', env })).toEqual({ reasons: ['policy'] });
  expect(detectWinNativeMode({ platform: 'linux', env })).toBeNull();
  expect(detectWinNativeMode({ platform: 'darwin', env })).toBeNull();
});

test('checks the real file byte limit before parsing the ledger', () => {
  const repositoryRoot = mkdtempSync(join(tmpdir(), 'win-native-caps-policy-'));
  try {
    const policyDir = join(repositoryRoot, 'graphs', 'policies');
    mkdirSync(policyDir, { recursive: true });
    const path = join(policyDir, 'desktop-win-native-caps.yaml');
    const valid = fixture(row).readFile();
    const atLimit = valid.replace('512', String(Buffer.byteLength(valid)));
    writeFileSync(path, atLimit);
    expect(winNativeCaps({ repositoryRoot })).toHaveLength(1);
    writeFileSync(path, atLimit + '\n[invalid YAML');
    expect(() => winNativeCaps({ repositoryRoot })).toThrow('max_file_bytes exceeded');
    writeFileSync(path, valid.replace('max_file_bytes: 512', 'max_file_bytes: 65536') + '\n[' + 'x'.repeat(16384));
    expect(() => winNativeCaps({ repositoryRoot })).toThrow('max_file_bytes exceeded');
  } finally {
    rmSync(repositoryRoot, { recursive: true, force: true });
  }
});

test('clamps inflated ledger limits to the fixed policy', () => {
  const inflated = fixture(row).readFile()
    .replace('max_file_bytes: 512', 'max_file_bytes: 65536')
    .replace('max_rows: 2', 'max_rows: 100')
    .replace('max_string_length: 32', 'max_string_length: 1024')
    .replace('max_paths_per_row: 1', 'max_paths_per_row: 50');
  expect(winNativeCaps({ readFile: () => inflated })).toHaveLength(1);
  const cases = [
    [inflated + '\n#' + 'x'.repeat(16384), 'max_file_bytes exceeded'],
    [inflated + Array.from({ length: 48 }, (_, index) => '\n' + row.replace('id: fixture', `id: extra-${index}`)).join(''), 'max_rows exceeded'],
    [inflated.replace('measured', 'x'.repeat(513)), 'evidence exceeds max_string_length'],
    [inflated.replace(' }', `, routes: [${Array.from({ length: 25 }, (_, index) => `/path-${index}`).join(', ')}] }`), 'routes exceeds max_paths_per_row'],
  ] as const;
  for (const [policy, error] of cases) {
    expect(() => winNativeCaps({ readFile: () => policy })).toThrow(error);
  }
});

test('r4 an unlocked capability requires a registered scene and a release', () => {
  const extra = { id: 'fixture', status: 'ok', evidence: 'measured', scene: 'WIN-UNREGISTERED', unlock: '0.4.20' } as const;
  expect(() => verifyNativeCaps([...winNativeCaps(), extra])).toThrow(/fixture: missing scene pack/);
  expect(() => verifyNativeCaps([...winNativeCaps(), { ...extra, unlock: 'out-of-scope' }])).toThrow(/fixture: invalid unlock/);
});
