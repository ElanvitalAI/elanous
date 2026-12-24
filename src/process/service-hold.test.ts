import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { holdService, serviceHeld, serviceHoldMaxMs } from './service-hold';

const dirs: string[] = [];
const home = () => { const dir = mkdtempSync(join(tmpdir(), 'service-hold-')); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test('held from the note to its release; two notes are independent', () => {
  const dir = home();
  expect(serviceHeld(dir)).toBe(false);
  const update = holdService(dir, 'update'), install = holdService(dir, 'service install');
  expect(serviceHeld(dir)).toBe(true);
  install();
  expect(serviceHeld(dir)).toBe(true);
  update();
  expect(serviceHeld(dir)).toBe(false);
});

test('a dead writer, a note past its limit and a clock set back hold nothing, and the note is cleared', () => {
  const dir = home();
  const left = () => readdirSync(join(dir, 'service-hold')).length;
  holdService(dir, 'update', () => 0);
  expect(serviceHeld(dir, () => serviceHoldMaxMs - 1)).toBe(true);
  expect(serviceHeld(dir, () => serviceHoldMaxMs)).toBe(false);
  expect(left()).toBe(0);
  holdService(dir, 'update', () => 1);
  expect(serviceHeld(dir, () => 0)).toBe(false);
  holdService(dir, 'update');
  expect(serviceHeld(dir, Date.now, () => false)).toBe(false);
  expect(left()).toBe(0);
});

test('a place that cannot be written never stops the update; a torn note holds nothing', () => {
  const dir = home();
  writeFileSync(join(dir, 'file'), '');
  expect(() => holdService(join(dir, 'file'), 'update')()).not.toThrow();
  holdService(dir, 'update')();
  writeFileSync(join(dir, 'service-hold', '1-x.json'), '{"pid":');
  expect(serviceHeld(dir)).toBe(false);
});
