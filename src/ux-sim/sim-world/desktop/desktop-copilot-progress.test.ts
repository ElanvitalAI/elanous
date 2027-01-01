import { expect, test } from 'bun:test';
import { hasPassingCopilotProgress } from './desktop-copilot-view.js';

test('Copilot progress requires at least one passing check', () => {
  expect(hasPassingCopilotProgress('0 of 0 checks pass')).toBe(false);
  expect(hasPassingCopilotProgress('1 of 1 checks pass')).toBe(true);
  expect(hasPassingCopilotProgress('12 of 12 checks pass')).toBe(true);
  expect(hasPassingCopilotProgress('1 of 2 checks pass')).toBe(false);
  expect(hasPassingCopilotProgress('unknown')).toBe(false);
  expect(hasPassingCopilotProgress('')).toBe(false);
});

test('Copilot progress agrees with the number of displayed checks', () => {
  expect(hasPassingCopilotProgress('1 of 1 checks pass', 2)).toBe(false);
  expect(hasPassingCopilotProgress('2 of 2 checks pass', 2)).toBe(true);
  expect(hasPassingCopilotProgress('1 of 1 checks pass', 0)).toBe(false);
});

test('Copilot progress rejects a trailing newline', () => {
  expect(hasPassingCopilotProgress('2 of 2 checks pass\n')).toBe(false);
  expect(hasPassingCopilotProgress('2 of 2 checks pass')).toBe(true);
});

test('Copilot progress rejects actual line terminators', () => {
  expect(hasPassingCopilotProgress('2 of 2 checks pass\n')).toBe(false);
  expect(hasPassingCopilotProgress('2 of 2 checks pass\r\n')).toBe(false);
  expect(hasPassingCopilotProgress('2 of 2 checks pass\n', 2)).toBe(false);
});

test('Copilot progress rejects malformed and incomplete progress lines', () => {
  expect(hasPassingCopilotProgress('01 of 01 checks pass', 1)).toBe(false);
  expect(hasPassingCopilotProgress('2 of 2 checks pass\nunknown', 2)).toBe(false);
  expect(hasPassingCopilotProgress('2 of 3 checks pass', 3)).toBe(false);
  expect(hasPassingCopilotProgress('10 of 10 checks pass', 10)).toBe(true);
});
