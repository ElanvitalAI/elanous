// GOAL-MAIN-TYPES-011774177ED3-PROOF — verifies the 5 desktop sim test fixtures satisfy
// SimWorldScenarioContext (explicit readProduct, no TS2741 or other compiler diagnostics,
// no forbidden type escapes, no weakened product type, and no weakened tsconfig strictness).
// Recorded failure: TRAIN-MANAGER, main-types:011774177ED3, head 7738146c8505.
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { productReader } from '../product-files.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

const TARGET_FILES = [
  'src/ux-sim/sim-world/desktop/GOAL-WIN-SIGN-SKIP-THIRD-PARTY-SIGNED-PROOF.sim.test.ts',
  'src/ux-sim/sim-world/desktop/grant-rehearsal.sim.test.ts',
  'src/ux-sim/sim-world/desktop/kd-desktop-practice-gate.sim.test.ts',
  'src/ux-sim/sim-world/desktop/mac-onboard-doctor-tools.sim.test.ts',
  'src/ux-sim/sim-world/desktop/NETWORK-PREFLIGHT-CHECK.sim.test.ts',
] as const;

const FORBIDDEN_ESCAPES = [
  /\bas\s+any\b/u,
  /:\s*any\b/u,
  /\bas\s+unknown\s+as\b/u,
  /@ts-ignore/u,
  /@ts-expect-error/u,
  /\bas\s+never\b/u,
] as const;

function verifyContextInterface(typesPath: string): string | null {
  let text: string;
  try {
    text = readFileSync(typesPath, 'utf8');
  } catch {
    return `could not read ${typesPath}`;
  }
  const source = ts.createSourceFile(typesPath, text, ts.ScriptTarget.Latest, true);
  let foundInterface = false;
  let validMember = false;
  for (const stmt of source.statements) {
    if (!ts.isInterfaceDeclaration(stmt) || stmt.name.text !== 'SimWorldScenarioContext') continue;
    foundInterface = true;
    for (const member of stmt.members) {
      if (!member.name || member.name.getText(source) !== 'readProduct') continue;
      if (member.questionToken !== undefined) {
        return 'SimWorldScenarioContext.readProduct was weakened to optional';
      }
      if (ts.isMethodSignature(member)) {
        const param = member.parameters[0];
        const paramOk = member.parameters.length === 1 && param?.type?.kind === ts.SyntaxKind.StringKeyword;
        const returnOk = member.type?.kind === ts.SyntaxKind.StringKeyword;
        if (paramOk && returnOk) validMember = true;
      }
    }
  }
  if (!foundInterface) return 'SimWorldScenarioContext interface not found in src/ux-sim/sim-world/types.ts';
  if (!validMember) return 'expected required readProduct(path: string): string on SimWorldScenarioContext';
  return null;
}

function verifyFixtureAst(rel: string, absPath: string): string | null {
  let text: string;
  try {
    text = readFileSync(absPath, 'utf8');
  } catch {
    return `${rel}: could not read fixture file`;
  }
  const source = ts.createSourceFile(absPath, text, ts.ScriptTarget.Latest, true);
  let runCallsWithObject = 0;
  let problem: string | null = null;

  function visit(node: ts.Node): void {
    if (problem !== null) return;
    if (
      ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'run'
      && node.arguments.length >= 1
    ) {
      const arg = node.arguments[0]!;
      if (!ts.isObjectLiteralExpression(arg)) {
        problem = `${rel}: expected .run(...) argument to be a typed object literal without cast`;
        return;
      }
      runCallsWithObject++;
      const argText = arg.getText(source);
      for (const pattern of FORBIDDEN_ESCAPES) {
        if (pattern.test(argText)) {
          problem = `${rel}: forbidden type escape ${pattern.source} inside .run(...) context object`;
          return;
        }
      }
      const prop = arg.properties.find(
        (p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText(source) === 'readProduct',
      );
      if (!prop) {
        problem = `${rel}: missing explicit readProduct property in .run(...) context object`;
        return;
      }
      const initText = prop.initializer.getText(source);
      if (!/\bthrow\s+new\s+Error\b/u.test(initText)) {
        problem = `${rel}: readProduct fixture must throw on unexpected read instead of hiding absence`;
        return;
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(source);
  if (problem !== null) return problem;
  if (runCallsWithObject === 0) return `${rel}: expected at least one .run({...}) call`;
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-011774177ED3-PROOF',
    title: 'Five desktop sim test fixtures provide readProduct and pass TypeScript without TS2741',
    async run(ctx) {
      const startedAt = performance.now();

      // 1 · Compiler settings check: repository tsconfig.json is readable, valid, and keeps strictness intact.
      const tsconfigText = ctx.readProduct('tsconfig.json');
      const config = ts.parseConfigFileTextToJson(join(REPO_ROOT, 'tsconfig.json'), tsconfigText);
      if (config.error) {
        return simWorldFailure(
          `tsconfig unreadable: ${ts.flattenDiagnosticMessageText(config.error.messageText, ' ')}`,
          'tsconfig-unreadable',
        );
      }
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, REPO_ROOT);
      if (parsed.errors.length > 0) {
        return simWorldFailure(
          `tsconfig invalid: ${parsed.errors.map((e) => ts.flattenDiagnosticMessageText(e.messageText, ' ')).join('; ')}`,
          'tsconfig-invalid',
        );
      }
      if (parsed.options.strict !== true || parsed.options.declaration !== true) {
        return simWorldFailure(
          `expected tsconfig strict=true and declaration=true, observed strict=${String(parsed.options.strict)} declaration=${String(parsed.options.declaration)}`,
          'compiler-settings-weakened',
        );
      }

      // 2 · Product type check: SimWorldScenarioContext still requires readProduct(path: string): string.
      const ifaceProblem = verifyContextInterface(join(REPO_ROOT, 'src/ux-sim/sim-world/types.ts'));
      if (ifaceProblem !== null) {
        return simWorldFailure(ifaceProblem, 'product-type-weakened');
      }

      // 3 · Real TypeScript compiler check across all 5 desktop sim test fixtures using repo tsconfig options.
      const absFiles = TARGET_FILES.map((rel) => resolve(REPO_ROOT, rel));
      const program = ts.createProgram(absFiles, { ...parsed.options, noEmit: true });
      const diagnostics: string[] = [];
      for (let i = 0; i < absFiles.length; i++) {
        const abs = absFiles[i]!;
        const rel = TARGET_FILES[i]!;
        const source = program.getSourceFile(abs);
        if (!source) {
          diagnostics.push(`${rel}: missing from TypeScript program`);
          continue;
        }
        for (const d of [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]) {
          diagnostics.push(`${rel}: TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
        }
      }

      const elapsedMs = Math.round(performance.now() - startedAt);
      if (diagnostics.length > 0) {
        ctx.recorder.event('main-types.typecheck-failed', { count: diagnostics.length, first: diagnostics[0] });
        ctx.recorder.event('simkit.metric', {
          tasks: TARGET_FILES.length, completed: 0, hints: 0, calls: 1, timeMs: elapsedMs,
        });
        return simWorldFailure(diagnostics.join('\n'), 'typecheck-diagnostics-present');
      }

      // 4 · AST fixture check: explicit readProduct on every .run({...}) call, no type escapes, no hidden absence.
      for (let i = 0; i < TARGET_FILES.length; i++) {
        const problem = verifyFixtureAst(TARGET_FILES[i]!, absFiles[i]!);
        if (problem !== null) {
          ctx.recorder.event('main-types.fixture-failed', { file: TARGET_FILES[i], problem });
          return simWorldFailure(problem, 'fixture-contract-violation');
        }
      }

      // 5 · Runtime absence check: productReader refuses missing files in ctx.universeRoot without recording them.
      mkdirSync(ctx.universeRoot, { recursive: true });
      const seen = new Set<string>();
      const reader = productReader(ctx.universeRoot, ctx.recorder, seen);
      let missingError = '';
      try {
        reader('nonexistent-product.ts');
      } catch (err) {
        missingError = err instanceof Error ? err.message : String(err);
      }
      if (missingError !== 'product file expected an existing file, observed "nonexistent-product.ts"' || seen.size !== 0) {
        return simWorldFailure(
          `expected missing product read to throw and record nothing, observed error=${JSON.stringify(missingError)} seen=${seen.size}`,
          'product-reader-hidden-absence',
        );
      }

      ctx.recorder.event('main-types.typecheck-passed', {
        files: TARGET_FILES.length,
        strict: true,
        diagnostics: 0,
      });
      ctx.recorder.event('simkit.metric', {
        tasks: TARGET_FILES.length,
        completed: TARGET_FILES.length,
        hints: 0,
        calls: 1,
        timeMs: elapsedMs,
      });
      return { ok: true };
    },
  },
];
