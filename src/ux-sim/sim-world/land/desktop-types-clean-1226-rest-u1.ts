import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const paths = ['apps/desktop/src/member-preload.ts', 'apps/desktop/src/credit-redeem/preload.ts'] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-TYPES-CLEAN-1226-REST-U1',
  title: 'Desktop preload global declarations agree',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'preload-check');
    mkdirSync(root, { recursive: true });
    const globals: string[][] = [];
    const bindings: string[][] = [];
    const modules: boolean[] = [];
    const copies: string[] = [];
    const exposures: Array<Record<string, any>> = [];
    const calls: unknown[][] = [];
    for (const [index, path] of paths.entries()) {
      const source = readFileSync(join(process.cwd(), path), 'utf8');
      const copy = join(root, `${index}.ts`);
      writeFileSync(copy, source);
      copies.push(copy);
      const parsed = ts.createSourceFile(copy, readFileSync(copy, 'utf8'), ts.ScriptTarget.Latest, true);
      modules.push(ts.isExternalModule(parsed));
      const names: string[] = [];
      for (const statement of parsed.statements) if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name)) names.push(declaration.name.text);
          else if (ts.isObjectBindingPattern(declaration.name)) for (const element of declaration.name.elements) if (ts.isIdentifier(element.name)) names.push(element.name.text);
        }
      }
      bindings.push(names.sort());
      globals.push(ts.isExternalModule(parsed) ? [] : names);
      const exposed: Record<string, any> = {};
      const electron = {
        contextBridge: { exposeInMainWorld: (name: string, api: unknown) => { exposed[name] = api; } },
        ipcRenderer: { invoke: (...args: unknown[]) => { calls.push(args); return Promise.resolve('ok'); }, on: () => {} },
      };
      const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
      runInNewContext(js, { require: (name: string) => { if (name !== 'electron') throw new Error(`unexpected module ${name}`); return electron; }, exports: {}, Object });
      exposures.push(exposed);
    }
    ctx.recorder.event('preload-globals', { bindings, globals });
    if (JSON.stringify(bindings) !== JSON.stringify([['contextBridge', 'ipcRenderer'], ['contextBridge', 'ipcRenderer']])) return simWorldFailure(`C1 expected matching preload bindings, got ${JSON.stringify(bindings)}`);
    if (JSON.stringify(globals) !== JSON.stringify([[], []])) return simWorldFailure(`C1 expected both global sets empty, got ${JSON.stringify(globals)}`);
    if (JSON.stringify(modules) !== JSON.stringify([true, true])) return simWorldFailure(`E1 expected both preloads to remain modules, got ${JSON.stringify(modules)}`);
    // Reproduce the collision with two script inputs, then make each a module as in
    // the real preloads. This tests the compiler boundary rather than just its shape.
    const synthetic = [0, 1].map(index => join(root, `synthetic-${index}.ts`));
    for (const file of synthetic) writeFileSync(file, 'const contextBridge = 1, ipcRenderer = 2;\n');
    const collisions = () => ts.createProgram(synthetic, { noEmit: true, noLib: true, noResolve: true, types: [] })
      .getSemanticDiagnostics().filter(d => d.code === 2451);
    const before = collisions();
    if (before.length !== 4) return simWorldFailure(`U1 expected four TS2451 diagnostics for matching script globals, got ${before.length}`);
    for (const file of synthetic) writeFileSync(file, 'export {};\nconst contextBridge = 1, ipcRenderer = 2;\n');
    const after = collisions();
    ctx.recorder.event('synthetic-preload-collision', { before: before.length, after: after.length });
    if (after.length !== 0) return simWorldFailure(`U1 expected module isolation to remove TS2451 diagnostics, got ${after.length}`);
    const program = ts.createProgram(copies, { noEmit: true, noLib: true, noResolve: true, types: [] });
    const redeclarations = program.getSemanticDiagnostics().filter(d => d.code === 2451);
    if (redeclarations.length !== 0) return simWorldFailure(`E1 expected no TS2451 redeclarations, got ${redeclarations.length}`);
    if (JSON.stringify(Object.keys(exposures[0])) !== JSON.stringify(['elanousMember']) || JSON.stringify(Object.keys(exposures[1])) !== JSON.stringify(['elanousGrant'])) return simWorldFailure('E1 expected the existing member and grant bridge names');
    await exposures[0].elanousMember.action('synthetic-member');
    await exposures[1].elanousGrant.preview('synthetic-code', null);
    if (JSON.stringify(calls) !== JSON.stringify([['elanous:member:action', 'synthetic-member'], ['elanous:grant:preview', 'synthetic-code', null]])) return simWorldFailure(`U1 expected synthetic IPC calls, got ${JSON.stringify(calls)}`);
    return { ok: true };
  },
}];
