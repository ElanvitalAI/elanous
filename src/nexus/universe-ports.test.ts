// NEXUS-PORT-POLICY — the production universe sits on the table's port; test universes and other roots are not judged.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkNexusPort, loadNexusPortPolicy, parseNexusPortPolicy } from './universe-ports.js';

const home = '/home/op';
const policy = parseNexusPortPolicy(`
version: 1
production: { nexus: 31415, tailnet_gate: 31414, state_roots: ['~/.elanous', '~/.elanous-hqstate'], retired: [31416] }
test: { fallback_start: 31420, band: { start: 31450, end: 31499 } }
isolated_build: { band: { start: 31416, end: 31499 } }
offline: { band: { start: 31500, end: 31509 } }
on_mismatch: warn
`);

test('the canonical policy parses and names 31415 as the production door', () => {
  const canonical = loadNexusPortPolicy();
  expect(canonical.production.nexus).toBe(31415);
  expect(canonical.production.retired).toContain(31416);
  expect(canonical.on_mismatch).toBe('refuse');
});

test('production root on the table port is ok; on the retired port it is a mismatch', () => {
  expect(checkNexusPort({ stateDir: '/home/op/.elanous-hqstate', port: 31415, isTest: false }, policy, home).kind).toBe('ok');
  expect(checkNexusPort({ stateDir: '/home/op/.elanous-hqstate', port: 31416, isTest: false }, policy, home))
    .toEqual({ kind: 'mismatch', port: 31416, expected: 31415, retired: true, action: 'warn' });
});

test('test instances and other state roots are not judged', () => {
  expect(checkNexusPort({ stateDir: '/home/op/.elanous-hqstate', port: 31420, isTest: true }, policy, home).kind).toBe('not-production');
  expect(checkNexusPort({ stateDir: '/repo/.elanous-test', port: 31420, isTest: false }, policy, home).kind).toBe('not-production');
});

const BANDS = `test: { fallback_start: 31420, band: { start: 31450, end: 31499 } }
isolated_build: { band: { start: 31416, end: 31499 } }
offline: { band: { start: 31500, end: 31509 } }
`;
test('an invalid policy fails closed', () => {
  const prod = 'version: 1\nproduction: { nexus: 31415, tailnet_gate: 31414, state_roots: [x], retired: [31416] }\non_mismatch: warn\n';
  expect(parseNexusPortPolicy(prod + BANDS).production.nexus).toBe(31415);
  expect(() => parseNexusPortPolicy(prod)).toThrow();                                            // bands missing
  expect(() => parseNexusPortPolicy(prod + BANDS.replace('start: 31450, end: 31499', 'start: 31499, end: 31450'))).toThrow(); // inverted
  expect(() => parseNexusPortPolicy(prod + BANDS.replace('start: 31416, end: 31499', 'start: 31410, end: 31499'))).toThrow(); // prod port inside a band
  expect(() => parseNexusPortPolicy(prod + BANDS.replace('fallback_start: 31420', 'fallback_start: 31415'))).toThrow();
  expect(() => parseNexusPortPolicy(prod.replace('tailnet_gate: 31414', 'tailnet_gate: 31415') + BANDS)).toThrow();
  expect(() => parseNexusPortPolicy(prod.replace('retired: [31416]', 'retired: [31415]') + BANDS)).toThrow();
});

test('symlinked production state root matches policy roots for both 31415 and retired 31416', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexus-port-symlink-'));
  try {
    const fakeHome = join(dir, 'home');
    const target = join(dir, 'real-hqstate');
    mkdirSync(fakeHome, { recursive: true });
    mkdirSync(target, { recursive: true });
    symlinkSync(target, join(fakeHome, '.elanous'));
    expect(checkNexusPort({ stateDir: target, port: 31415, isTest: false }, policy, fakeHome))
      .toEqual({ kind: 'ok', port: 31415 });
    expect(checkNexusPort({ stateDir: target, port: 31416, isTest: false }, policy, fakeHome))
      .toEqual({ kind: 'mismatch', port: 31416, expected: 31415, retired: true, action: 'warn' });
    expect(checkNexusPort({ stateDir: target, port: 31416, isTest: true }, policy, fakeHome))
      .toEqual({ kind: 'not-production' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
