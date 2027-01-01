import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classifyTypeCheckScene,
  classifyTypeCheckSceneSource,
  isDeclaredTypeCheckScene,
  isTypeCheckScene,
} from './type-check-scene.js';

describe('type-check-scene classifier', () => {
  test('identifies declared type-program scenes', () => {
    expect(isDeclaredTypeCheckScene({ id: 'A', module: 'src/ux-sim/sim-world/gate/a.ts', typeCheck: true })).toBe(true);
    expect(isDeclaredTypeCheckScene({ id: 'B', module: 'src/ux-sim/sim-world/gate/b.ts', typeProgram: true })).toBe(true);
    expect(isDeclaredTypeCheckScene({ id: 'C', module: 'src/ux-sim/sim-world/gate/c.ts', needs: ['type-program'] })).toBe(true);
    expect(isDeclaredTypeCheckScene({ id: 'D', module: 'src/ux-sim/sim-world/gate/d.ts', tools: ['tsgo'] })).toBe(true);
    expect(isDeclaredTypeCheckScene({ id: 'E', module: 'src/ux-sim/sim-world/gate/e.ts', tools: ['tsc'] })).toBe(true);
    expect(isDeclaredTypeCheckScene({ id: 'F', module: 'src/ux-sim/sim-world/gate/f.ts', needs: ['database'], tools: ['typst'] })).toBe(false);

    const res = classifyTypeCheckScene({
      row: { id: 'A', module: 'src/ux-sim/sim-world/gate/a.ts', needs: ['type-program'] },
      source: 'export const x = 1;',
    });
    expect(res).toEqual({ isTypeCheck: true, reason: 'declared', signals: ['declared'] });
  });

  test('identifies scene sources calling createProgram, tsc, or tsgo', () => {
    const createProgramSrc = `
      import ts from 'typescript';
      export function run() {
        const program = ts.createProgram(['a.ts'], { noEmit: true });
        return program.getSemanticDiagnostics();
      }
    `;
    expect(classifyTypeCheckSceneSource(createProgramSrc)).toEqual({
      isTypeCheck: true,
      reason: 'createProgram',
      signals: ['createProgram'],
    });

    const namedCreateProgramSrc = `
      import { createProgram } from 'typescript';
      const p = createProgram(['a.ts'], {});
    `;
    expect(classifyTypeCheckSceneSource(namedCreateProgramSrc)).toEqual({
      isTypeCheck: true,
      reason: 'createProgram',
      signals: ['createProgram'],
    });

    const tscSrc = `
      import { spawnSync } from 'node:child_process';
      const check = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit'], { encoding: 'utf8' });
    `;
    expect(classifyTypeCheckSceneSource(tscSrc)).toEqual({
      isTypeCheck: true,
      reason: 'tsc',
      signals: ['tsc'],
    });

    const tsgoSrc = `
      import { spawnSync } from 'node:child_process';
      import { join } from 'node:path';
      const check = spawnSync(join(repo, 'node_modules/.bin/tsgo'), ['--noEmit'], { encoding: 'utf8' });
    `;
    expect(classifyTypeCheckSceneSource(tsgoSrc)).toEqual({
      isTypeCheck: true,
      reason: 'tsgo',
      signals: ['tsgo'],
    });

    const bunShellTsgo = `
      import { $ } from 'bun';
      await $\`tsgo --noEmit -p tsconfig.json\`;
    `;
    expect(classifyTypeCheckSceneSource(bunShellTsgo)).toEqual({
      isTypeCheck: true,
      reason: 'tsgo',
      signals: ['tsgo'],
    });
  });

  test('does not classify ordinary scenes, comments, assertions, or syntax-only AST scenes as type checks', () => {
    const ordinary = `
      import assert from 'node:assert/strict';
      import { createSourceFile, ScriptTarget } from 'typescript';
      // This comment mentions ts.createProgram, tsc, and tsgo.
      export async function run(ctx: { recorder: { event: (k: string, d?: unknown) => void } }) {
        const sf = createSourceFile('a.ts', 'export const a = 1;', ScriptTarget.Latest, true);
        const msg = 'tsc and tsgo and createProgram are words in a string';
        ctx.recorder.event('tsgo', { tool: 'tsc', fn: 'createProgram' });
        assert.ok(sf.statements.length === 1 && msg.includes('tsc'));
        return { ok: true };
      }
    `;
    expect(classifyTypeCheckSceneSource(ordinary)).toEqual({
      isTypeCheck: false,
      reason: null,
      signals: [],
    });
    expect(classifyTypeCheckSceneSource('')).toEqual({
      isTypeCheck: false,
      reason: null,
      signals: [],
    });
    expect(isTypeCheckScene({ row: { id: 'ORD', module: 'src/ux-sim/sim-world/gate/ord.ts' }, source: ordinary })).toBe(false);
  });

  test('reads modulePath from disk and throws loudly when unreadable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'type-check-scene-'));
    try {
      const file = join(dir, 'scene.ts');
      writeFileSync(file, `import ts from 'typescript'; const p = ts.createProgram([], {});\n`);
      expect(isTypeCheckScene({ modulePath: file })).toBe(true);
      expect(() => isTypeCheckScene({ modulePath: join(dir, 'missing.ts') })).toThrow('could not read scene source');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
