import { expect, test } from 'bun:test';
import { isKnownBaselineDiagnostic } from './main-types-1e07974477d2-rest-remaining.js';

test('known compiler diagnostics survive line movement but do not hide other errors', () => {
  expect(isKnownBaselineDiagnostic('src/llm/acp-llm/backends.ts(438,109): error TS2345: Argument of type \'string | import("node:url").URL\' is not assignable to parameter of type \'string | URL\'.')).toBe(true);
  expect(isKnownBaselineDiagnostic('apps/desktop/src/shell/shell-dialog.ts(7,40): error TS2307: Cannot find module \'electron\' or its corresponding type declarations.')).toBe(true);
  expect(isKnownBaselineDiagnostic('src/llm/acp-llm/backends.ts(438,109): error TS2345: Argument of type \'number\' is not assignable')).toBe(false);
  expect(isKnownBaselineDiagnostic('other/src/llm/acp-llm/backends.ts(438,109): error TS2345: Argument of type \'string | import("node:url").URL\'')).toBe(false);
  expect(isKnownBaselineDiagnostic('')).toBe(false);
});
