import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { assertNoMergeDamage } from './goal-main-types-0122fbcb1f43-proof.js';

test('merge damage is rejected while valid test sources pass', () => {
  const root = mkdtempSync(join(tmpdir(), 'merge-damage-'));
  try {
    const path = join(root, 'fixture.ts');
    const check = (source: string) => {
      writeFileSync(path, source);
      const program = ts.createProgram([path], { noEmit: true, noLib: true });
      assertNoMergeDamage(program, program.getSourceFile(path)!);
    };
    expect(() => check('const value = 1;\n')).not.toThrow();
    expect(() => check('<<<<<<< HEAD\nconst value = 1;\n=======\nconst value = 2;\n>>>>>>> other\n')).toThrow();
    expect(() => check('const value = 1;\nconst value = 2;\n')).toThrow();
    expect(() => check('function f() {}\nfunction f() {}\n')).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
