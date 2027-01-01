import { expect, mock, test } from 'bun:test';
import * as fs from 'node:fs';
import { keyboardShortcutPlan } from '../../../graph-runner/capability-providers/computer-use-shortcuts.js';

// Mock only the policy read, in this isolated test process.
const readFile = fs.readFileSync;
const policyUrl = new URL('../../../../graphs/policies/computer-use-shortcuts.yaml', import.meta.url);
const original = readFile(policyUrl, 'utf8');
const changed = original.replace('win32: ctrl+c', 'win32: ctrl+shift+c');
mock.module('node:fs', () => ({ ...fs, readFileSync(path: fs.PathOrFileDescriptor, ...args: unknown[]) {
  if (String(path) === String(policyUrl)) return changed;
  return (readFile as (...args: any[]) => any)(path, ...args);
} }));

test('invalid chord omits only its action and leaves the plan usable', async () => {
  expect(changed).not.toBe(original);
  const plan = keyboardShortcutPlan('win32');
  expect(plan?.instruction).toContain('Prefer a listed keyboard shortcut');
  expect(plan?.actions).toEqual([
    { id: 'select-all', label: 'Select all', line: 'hotkey ctrl+a' },
    { id: 'find', label: 'Find', line: 'hotkey ctrl+f' },
  ]);
});
