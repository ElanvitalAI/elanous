import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { choosePowerShell, selectPowerShellEdition } from './edition.js';

const root = mkdtempSync(join(tmpdir(), 'ps-edition-'));
afterEach(() => rmSync(root, { recursive: true, force: true }));
test('script requirements and explicit versions', () => {
  expect(selectPowerShellEdition('#requires -PSEdition Desktop\nGet-Item .', undefined, [])).toBe('5.1');
  expect(selectPowerShellEdition('#requires -Version 5.1\nGet-Item .', undefined, [])).toBe('5.1');
  expect(selectPowerShellEdition('#requires -Version 5.1', '7', [])).toBe('7');
  expect(selectPowerShellEdition('Get-Item .', '5.1', [])).toBe('5.1');
  expect(selectPowerShellEdition('Get-Item .', undefined, [])).toBeUndefined();
});
test('module manifest is read without loading and cache follows file date', () => {
  const dir = join(root, 'OldCompany', '1.0');
  mkdirSync(dir, { recursive: true });
  const manifest = join(dir, 'OldCompany.psd1');
  writeFileSync(manifest, "@{ CompatiblePSEditions = @('Desktop') }");
  expect(selectPowerShellEdition('Import-Module OldCompany', undefined, [root])).toBe('5.1');
  expect(selectPowerShellEdition('Import-Module OldCompany', '7', [root])).toBe('7');
  writeFileSync(manifest, "@{ CompatiblePSEditions = @('Core') }");
  utimesSync(manifest, 1, 1);
  expect(selectPowerShellEdition('Import-Module OldCompany', undefined, [root])).toBeUndefined();
});
test('missing Windows PowerShell 5.1 gives an explicit error', () => {
  const result = choosePowerShell('#requires -Version 5.1', undefined, { SystemRoot: 'Z:\\missing' }, []);
  expect(result.version).toBe('5.1');
  expect(result.error).toContain('Windows PowerShell 5.1');
  expect(result.file).toBe('');
});
