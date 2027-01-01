import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const component = 'src/components/automations/EventRules.tsx';

export function misplaceClientDirective(source: string): { fixed: string; broken: string } {
  const file = ts.createSourceFile(component, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const directive = file.statements[0];
  assert.ok(directive && ts.isExpressionStatement(directive) && ts.isStringLiteral(directive.expression) && directive.expression.text === 'use client', 'client directive must be first');
  const firstImport = file.statements.find(ts.isImportDeclaration);
  assert.ok(firstImport, 'component must have an import');
  const start = directive.getStart(file);
  return {
    fixed: source.slice(start, firstImport.end),
    broken: source.slice(0, start) + source.slice(directive.end, firstImport.end) + '\n' + source.slice(start, directive.end) + source.slice(firstImport.end),
  };
}

function build(app: string) {
  // source: apps/pwa/scripts/static-generation.ts (two 300-second build attempts).
  const result = spawnSync(process.execPath, ['run', 'build'], { cwd: app, encoding: 'utf8', timeout: 700_000, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw result.error;
  assert.equal(result.signal, null, `build interrupted: ${result.signal}`);
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-BROKEN-WEB-BUILD-EFD935C8C740-PROOF',
  title: 'The automations screen builds and the original misplaced directive breaks the build',
  async run(ctx) {
    const scratch = mkdtempSync(join(ctx.universeRoot, 'web-build-proof-'));
    try {
      const app = join(scratch, 'apps/pwa');
      const originalApp = join(root, 'apps/pwa');
      mkdirSync(dirname(app), { recursive: true });
      cpSync(originalApp, app, { recursive: true, filter(source) {
        const parts = relative(originalApp, source).split(sep);
        return !parts.some(part => ['node_modules', '.next', 'out', '.pwa-generations'].includes(part));
      } });
      symlinkSync(realpathSync(join(originalApp, 'node_modules')), join(app, 'node_modules'), 'dir');
      for (const path of ['src', 'scripts', 'skills', 'scenarios', 'plugins', 'apps/desktop', 'graphs', 'catalog', 'docs', 'policies', 'node_modules']) {
        if (!existsSync(join(root, path))) continue;
        mkdirSync(dirname(join(scratch, path)), { recursive: true });
        symlinkSync(realpathSync(join(root, path)), join(scratch, path), 'dir');
      }
      const path = join(app, component);
      const source = ctx.readProduct(`apps/pwa/${component}`);
      assert.equal(readFileSync(path, 'utf8'), source, 'staged component must match the observed product');
      const { fixed, broken } = misplaceClientDirective(source);
      assert.equal(source.split(fixed).length, 2, 'expected one repaired directive boundary');
      const good = build(app);
      assert.equal(good.status, 0, good.output);
      assert.match(good.output, /\/automations\s/);
      assert.ok(existsSync(join(app, 'out/automations/index.html')), 'automations export missing');
      writeFileSync(path, broken);
      const bad = build(app);
      assert.notEqual(bad.status, 0, 'removed repair unexpectedly built');
      assert.match(bad.output, /The "use client" directive must be placed before other expressions/);
      assert.match(bad.output, /EventRules\.tsx/);
      assert.match(bad.output, /automations\/page\.tsx/);
      ctx.recorder.event('web-build-proof', { repaired: 'build passed; automations exported', removedRepair: 'build failed on misplaced use client in EventRules' });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: error instanceof Error ? error.stack ?? error.message : String(error) };
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
}];
