// GOAL-MAIN-TYPES-67201BDC1095-PROOF — Scenario test contexts supply required readProduct without type escapes
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../../');

const AFFECTED_FILES = [
  'src/ux-sim/sim-world/ops/rtcu-scenario-reaction-bench-weekly.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/rtcu-reaction-weekly.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/GOAL-RTCU-SUPERVISOR-METRICS-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/rtcu-run-report-weekly.sim.test.ts',
  'src/ux-sim/sim-world/desktop/coevo-demo-azure-3x.sim.test.ts',
] as const;

const REQUIRED_CONTEXT_KEYS = [
  'universeRoot',
  'scenarioId',
  'seed',
  'world',
  'engine',
  'random',
  'device',
  'recorder',
  'readProduct',
] as const;

const FORBIDDEN_ESCAPE = /\bas\s+(?:any|never)\b|\bas\s+unknown\s+as\b|:\s*any\b|@ts-ignore|@ts-expect-error/;

function collectScenarioContexts(source: ts.SourceFile): ts.ObjectLiteralExpression[] {
  const contexts: ts.ObjectLiteralExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'run'
      && node.arguments[0]
      && ts.isObjectLiteralExpression(node.arguments[0])
    ) {
      contexts.push(node.arguments[0]);
    }
    if (
      ts.isVariableDeclaration(node)
      && node.type
      && ts.isTypeReferenceNode(node.type)
      && node.type.typeName.getText(source) === 'SimWorldScenarioContext'
      && node.initializer
      && ts.isObjectLiteralExpression(node.initializer)
    ) {
      contexts.push(node.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return contexts;
}

function getPropertyNames(obj: ts.ObjectLiteralExpression, source: ts.SourceFile): string[] {
  const names: string[] = [];
  for (const prop of obj.properties) {
    if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop) || ts.isMethodDeclaration(prop)) {
      names.push(prop.name.getText(source));
    }
  }
  return names;
}

function hasExplicitThrowingReadProduct(obj: ts.ObjectLiteralExpression, source: ts.SourceFile): boolean {
  const reader = obj.properties.find(p => (ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p)) && p.name.getText(source) === 'readProduct');
  if (!reader) return false;
  if (FORBIDDEN_ESCAPE.test(reader.getText(source))) return false;
  if (ts.isMethodDeclaration(reader)) {
    return !!reader.body && reader.body.statements.length === 1 && ts.isThrowStatement(reader.body.statements[0]!);
  }
  if (
    ts.isPropertyAssignment(reader)
    && ts.isArrowFunction(reader.initializer)
    && ts.isBlock(reader.initializer.body)
    && reader.initializer.body.statements.length === 1
    && ts.isThrowStatement(reader.initializer.body.statements[0]!)
  ) {
    return true;
  }
  return false;
}

function enclosingStatementText(node: ts.Node, source: ts.SourceFile): string {
  let cur: ts.Node = node;
  while (cur.parent && !ts.isStatement(cur)) cur = cur.parent;
  return cur.getFullText(source);
}

function extractInterfaceSlice(source: ts.SourceFile, name: string): { node: ts.InterfaceDeclaration; text: string } | null {
  for (const stmt of source.statements) {
    if (ts.isInterfaceDeclaration(stmt) && stmt.name.text === name) {
      return { node: stmt, text: stmt.getText(source) };
    }
  }
  return null;
}

function runVirtualTypeCheck(typesSlice: string, keys: readonly string[]): readonly ts.Diagnostic[] {
  const valueByKey: Record<string, string> = {
    universeRoot: "''",
    scenarioId: "''",
    seed: '1',
    world: "'supervisors'",
    engine: "'legacy'",
    random: '() => 0.5',
    device: '() => { throw 0; }',
    recorder: '{}',
    readProduct: '() => { throw 0; }',
  };
  const fields = keys.map(k => `  ${k}: ${valueByKey[k] ?? 'undefined'},`).join('\n');
  const virtualText = [
    'type SimWorldPackId = string;',
    "type SimWorldEngine = 'legacy' | 'graph';",
    'interface SimWorldRecorder {}',
    typesSlice,
    `const checked: SimWorldScenarioContext = {\n${fields}\n};`,
    'void checked;',
  ].join('\n');

  const fileName = 'virtual-check.ts';
  const options: ts.CompilerOptions = {
    noEmit: true,
    noLib: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
  };
  const sf = ts.createSourceFile(fileName, virtualText, ts.ScriptTarget.ES2022, true);
  const host: ts.CompilerHost = {
    getSourceFile: name => (name === fileName ? sf : undefined),
    writeFile: () => {},
    getCurrentDirectory: () => '',
    getDirectories: () => [],
    fileExists: name => name === fileName,
    readFile: name => (name === fileName ? virtualText : undefined),
    getCanonicalFileName: name => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    getDefaultLibFileName: () => 'lib.d.ts',
  };
  const program = ts.createProgram([fileName], options, host);
  return program.getSemanticDiagnostics(sf);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-67201BDC1095-PROOF',
    title: 'Scenario test contexts supply required readProduct without type escapes',
    async run(ctx) {
      // 1. Verify compiler settings were not weakened.
      const tsconfigRaw = readFileSync(resolve(REPO_ROOT, 'tsconfig.json'), 'utf8');
      const tsconfig = JSON.parse(tsconfigRaw) as { compilerOptions?: { strict?: unknown }; include?: unknown };
      if (tsconfig.compilerOptions?.strict !== true) {
        return simWorldFailure(`tsconfig.json: expected compilerOptions.strict === true, observed ${String(tsconfig.compilerOptions?.strict)}`);
      }
      if (!Array.isArray(tsconfig.include) || !tsconfig.include.includes('src/**/*.ts')) {
        return simWorldFailure('tsconfig.json: expected include to contain "src/**/*.ts"');
      }

      // 2. Verify SimWorldScenarioContext still requires readProduct(path: string): string (no weaker product type).
      const typesText = readFileSync(resolve(REPO_ROOT, 'src/ux-sim/sim-world/types.ts'), 'utf8');
      const typesSource = ts.createSourceFile('src/ux-sim/sim-world/types.ts', typesText, ts.ScriptTarget.Latest, true);
      const deviceIface = extractInterfaceSlice(typesSource, 'SimWorldDeviceContext');
      const scenarioIface = extractInterfaceSlice(typesSource, 'SimWorldScenarioContext');
      if (!deviceIface || !scenarioIface) {
        return simWorldFailure('src/ux-sim/sim-world/types.ts: missing SimWorldDeviceContext or SimWorldScenarioContext');
      }
      const readProductMember = scenarioIface.node.members.find(
        m => (ts.isMethodSignature(m) || ts.isPropertySignature(m)) && m.name.getText(typesSource) === 'readProduct',
      );
      if (!readProductMember) {
        return simWorldFailure('src/ux-sim/sim-world/types.ts: SimWorldScenarioContext is missing readProduct');
      }
      if (readProductMember.questionToken) {
        return simWorldFailure('src/ux-sim/sim-world/types.ts: SimWorldScenarioContext.readProduct must remain required (not optional)');
      }
      const typesSlice = `${deviceIface.text}\n${scenarioIface.text}`;

      // 3. Verify all 5 affected test files supply a clean, throwing readProduct and pass real TS2741 checks.
      let mutationReproduced = 0;
      for (const file of AFFECTED_FILES) {
        // Test fixtures themselves are outside productReader's non-test scope.
        const text = readFileSync(resolve(REPO_ROOT, file), 'utf8');
        const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
        const contexts = collectScenarioContexts(source);
        if (contexts.length !== 1) {
          return simWorldFailure(`${file}: expected 1 typed SimWorldScenarioContext literal, observed ${contexts.length}`);
        }
        const contextObj = contexts[0]!;
        const stmtText = enclosingStatementText(contextObj, source);
        if (FORBIDDEN_ESCAPE.test(stmtText)) {
          return simWorldFailure(`${file}: forbidden type-escape token found in SimWorldScenarioContext statement`);
        }
        const keys = getPropertyNames(contextObj, source);
        const missingKeys = REQUIRED_CONTEXT_KEYS.filter(k => !keys.includes(k));
        if (missingKeys.length > 0) {
          return simWorldFailure(`${file}: SimWorldScenarioContext literal missing required keys: ${missingKeys.join(', ')}`);
        }
        if (!hasExplicitThrowingReadProduct(contextObj, source)) {
          return simWorldFailure(`${file}: expected an explicit throwing readProduct implementation in SimWorldScenarioContext`);
        }

        // Real TypeScript semantic check with actual extracted keys: must produce 0 diagnostics.
        const cleanDiags = runVirtualTypeCheck(typesSlice, keys);
        if (cleanDiags.length !== 0) {
          const msgs = cleanDiags.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; ');
          return simWorldFailure(`${file}: unexpected semantic diagnostics with extracted keys: ${msgs}`);
        }

        // E1 regression check: removing readProduct must reproduce TS2741 for SimWorldScenarioContext.
        const withoutReadProduct = keys.filter(k => k !== 'readProduct');
        const mutatedDiags = runVirtualTypeCheck(typesSlice, withoutReadProduct);
        const ts2741 = mutatedDiags.find(
          d => d.code === 2741 && ts.flattenDiagnosticMessageText(d.messageText, ' ').includes("Property 'readProduct' is missing"),
        );
        if (!ts2741) {
          return simWorldFailure(`${file}: removing readProduct did not reproduce TS2741`);
        }
        mutationReproduced += 1;
      }

      ctx.recorder.event('main-types-67201bdc1095-checked', {
        files: AFFECTED_FILES.length,
        ts2741Errors: 0,
        mutationTs2741Reproduced: mutationReproduced,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: AFFECTED_FILES.length,
        completed: AFFECTED_FILES.length,
        hints: 0,
        calls: AFFECTED_FILES.length,
      });
      return { ok: true };
    },
  },
];
