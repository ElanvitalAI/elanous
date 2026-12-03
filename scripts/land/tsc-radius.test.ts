// TSC-RADIUS CLI helpers — expectations are independent literals.
import { expect, test } from 'bun:test';
import { suppliesAmbient } from './tsc-radius.js';

test('ambient = AST augmentation or a script file, never a comment that mentions it', () => {
  expect(suppliesAmbient('src/a.ts', "/** files that declare global / ambient module augmentations */\nimport { x } from './x.js';\nexport const y = x;\n")).toBe(false);
  expect(suppliesAmbient('src/b.ts', "export {};\ndeclare global { interface Window { z: number } }\n")).toBe(true);
  expect(suppliesAmbient('src/c.ts', "export {};\ndeclare module 'yaml' { export const extra: number; }\n")).toBe(true);
  expect(suppliesAmbient('src/d.ts', 'const loose = 1;\n')).toBe(true);
});
