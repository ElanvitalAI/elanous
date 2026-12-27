import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { productReader } from '../product-files.js';
import type { SimWorldScenario } from '../types.js';

// Check the real fixture argument expressions against the real context type without
// loading each test's unrelated application dependency graph. This is a focused
// context check, not a substitute for the full project type gate.
function contextTypeErrors(checkout: string): string[] {
  const files = [
    'src/browser-world/saved-signin-chat.test.ts',
    'src/browser-world/world-scene.test.ts',
    'src/platform/win-mode-switch.test.ts',
    'src/kit/elan-organ/watch-l0.test.ts',
    'src/worker/fleet-decompose.test.ts',
    'src/graph-v2/schema.test.ts',
  ];
  const virtual = new Map<string, string>();
  for (const [index, file] of files.entries()) {
    const source = ts.createSourceFile(file, readFileSync(join(checkout, file), 'utf8'), ts.ScriptTarget.Latest, true);
    const contexts: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'run'
        && node.arguments.length === 1 && ts.isObjectLiteralExpression(node.arguments[0])) {
        const object = node.arguments[0];
        const names = object.properties.map(property => property.name?.getText(source));
        if (names.includes('recorder') && names.includes('random') && names.includes('engine')) contexts.push(object.getText(source));
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (contexts.length !== 1) throw new Error(`${file}: expected one scenario context, found ${contexts.length}`);
    const modulePath = (name: string) => JSON.stringify(join(checkout, 'src/ux-sim/sim-world', `${name}.js`));
    virtual.set(join(checkout, `.sim-context-${index}.ts`), `
import type { SimWorldScenario, SimWorldEngine } from ${modulePath('types')};
import { join } from 'node:path';
import { productReader } from ${modulePath('product-files')};
import { createSimWorldRecorder } from ${modulePath('recorder')};
declare const root: string, universeRoot: string, seed: number, world: string, engine: SimWorldEngine;
declare const scenario: SimWorldScenario, scene: SimWorldScenario;
const events: unknown[] = [];
const recorder = createSimWorldRecorder({dir: '.', world:'x', scenario:'x', engine:'legacy', seed:1});
scenario.run(${contexts[0]});
`);
  }
  const config = ts.readConfigFile(join(checkout, 'tsconfig.json'), ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, checkout, { noEmit: true }, join(checkout, 'tsconfig.json'));
  if (parsed.errors.length) throw new Error(ts.flattenDiagnosticMessageText(parsed.errors[0]!.messageText, '\n'));
  const host = ts.createCompilerHost(parsed.options);
  const originalGetSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (file, languageVersion, onError, shouldCreateNewSourceFile) => {
    const text = virtual.get(resolve(file));
    return text === undefined ? originalGetSourceFile(file, languageVersion, onError, shouldCreateNewSourceFile)
      : ts.createSourceFile(file, text, languageVersion, true);
  };
  const program = ts.createProgram([...virtual.keys()], parsed.options, host);
  return ts.getPreEmitDiagnostics(program).map(diagnostic => {
    const file = diagnostic.file?.fileName;
    const index = file === undefined ? -1 : [...virtual.keys()].indexOf(resolve(file));
    return `${files[index] ?? file ?? 'compiler'}: TS${diagnostic.code} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`;
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-7DCD9F156D1B-PROOF',
  title: 'Product reader preserves content and failed reads',
  async run(ctx) {
    const errors = contextTypeErrors(process.cwd());
    if (errors.length !== 0) return { ok: false, diff: `scenario contexts expected zero type errors: ${errors.join('; ')}` };
    const root = join(ctx.universeRoot, 'checkout');
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src/example.ts'), 'export const value = 17;\n');
    const seen = new Set<string>();
    const read = productReader(root, ctx.recorder, seen);
    const first = read('src/example.ts');
    const second = read('src/example.ts');
    if (first !== 'export const value = 17;\n' || second !== 'export const value = 17;\n') {
      return { ok: false, diff: 'product reader did not return the original file twice' };
    }
    let missing = '';
    try { read('src/missing.ts'); } catch (error) { missing = error instanceof Error ? error.message : String(error); }
    if (missing !== 'product file expected an existing file, observed "src/missing.ts"') {
      return { ok: false, diff: `missing product read expected an error, observed ${JSON.stringify(missing)}` };
    }
    if (JSON.stringify([...seen]) !== '["src/example.ts"]') {
      return { ok: false, diff: `failed read must not be recorded as a successful product read: ${JSON.stringify([...seen])}` };
    }
    return { ok: true };
  },
}];
