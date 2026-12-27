// GOAL-MAIN-TYPES-8817C282502B-PROOF — the four release-loop test files provide NODE_ENV on ProcessEnv and typecheck cleanly under Next's ambient ProcessEnv.
// The same release-loop files are covered by the earlier recovery cell's real TypeScript check.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as releaseLoopTypeScenarios } from './goal-main-types-e1384972aeb9-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const TEST_FILES = [
  'scripts/release-loop/docs-node.test.ts',
  'scripts/release-loop/emergency-publish-end-to-end-sim.test.ts',
  'scripts/release-loop/emergency-publish-graph-sim.test.ts',
  'scripts/release-loop/traffic-node.test.ts',
] as const;

const TYPE_DEPS = new Set(
  [
    'scripts/release-loop/docs-node.ts',
    'scripts/release-loop/emergency-publish-switch-sim.ts',
    'scripts/release-loop/emergency-publish-gate-node.ts',
    'scripts/release-loop/traffic-node.ts',
    'scripts/release-loop/node-verdict.ts',
    'scripts/release-loop/traffic-transition.ts',
    'src/graph-runner/runner.ts',
    'src/graph-runner/runner-types.ts',
    'src/graph-runner/runner-release-types.ts',
    'src/workflow-runtime/types.ts',
  ].map((file) => resolve(REPO_ROOT, file)),
);

const PRODUCT_ENV_CHECKS = [
  { file: 'scripts/release-loop/docs-node.ts', pattern: /\benv:\s*NodeJS\.ProcessEnv\b/u },
  { file: 'scripts/release-loop/emergency-publish-switch-sim.ts', pattern: /\benv:\s*NodeJS\.ProcessEnv\b/u },
  { file: 'scripts/release-loop/emergency-publish-gate-node.ts', pattern: /\benv:\s*NodeJS\.ProcessEnv\b/u },
  { file: 'scripts/release-loop/traffic-node.ts', pattern: /\benv:\s*NodeJS\.ProcessEnv\b/u },
] as const;

const FORBIDDEN = /:\s*any\b|\bas\s+any\b|\bas\s+unknown\s+as\b|@ts-ignore|@ts-expect-error|@ts-nocheck/u;
const REPORTED_CODES = new Set([2322, 2339, 2345, 2741]);

function checkProductContracts(): string | null {
  const tsconfig = JSON.parse(readFileSync(join(REPO_ROOT, 'tsconfig.json'), 'utf8')) as {
    compilerOptions?: { strict?: boolean };
  };
  if (tsconfig.compilerOptions?.strict !== true) {
    return 'tsconfig.json must keep strict: true';
  }
  for (const { file, pattern } of PRODUCT_ENV_CHECKS) {
    const text = readFileSync(join(REPO_ROOT, file), 'utf8');
    if (!pattern.test(text)) {
      return `${file} must keep NodeJS.ProcessEnv parameter type`;
    }
  }
  for (const file of TEST_FILES) {
    const text = readFileSync(join(REPO_ROOT, file), 'utf8');
    if (FORBIDDEN.test(text)) {
      return `${file} contains forbidden type-escape token (any / as unknown as / @ts-ignore / @ts-expect-error / @ts-nocheck)`;
    }
  }
  return null;
}

export function reportedTypeDiagnostics(): string[] {
  const options: ts.CompilerOptions = {
    types: ['bun-types', 'node'],
    typeRoots: [join(REPO_ROOT, 'node_modules/@types'), join(REPO_ROOT, 'node_modules')],
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
  };
  const host = ts.createCompilerHost(options);
  host.resolveModuleNames = (names, containing) =>
    names.map((name) => {
      const resolved = ts.resolveModuleName(name, containing, options, host).resolvedModule;
      if (name.startsWith('node:') || containing.includes('/node_modules/')) return resolved;
      if (resolved && TYPE_DEPS.has(resolve(resolved.resolvedFileName))) return resolved;
      return undefined;
    });
  // Next's ambient ProcessEnv narrows NODE_ENV to a required property across the repository compilation.
  const nextEnv = resolve(REPO_ROOT, '__next_process_env__.d.ts');
  const readSource = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...args) =>
    name === nextEnv
      ? ts.createSourceFile(name, "declare namespace NodeJS { interface ProcessEnv { readonly NODE_ENV: 'development' | 'production' | 'test' } }", ts.ScriptTarget.ES2022)
      : readSource(name, ...args);

  const rootFiles = [...TEST_FILES.map((file) => resolve(REPO_ROOT, file)), nextEnv];
  const program = ts.createProgram(rootFiles, options, host);

  for (const dep of TYPE_DEPS) {
    if (!program.getSourceFile(dep)) {
      throw new Error(`Required type dependency was not loaded: ${dep}`);
    }
  }

  const errors: string[] = [];
  for (const file of TEST_FILES) {
    const abs = resolve(REPO_ROOT, file);
    const source = program.getSourceFile(abs);
    if (!source) throw new Error(`Cannot read reported file: ${file}`);
    for (const diagnostic of program.getSemanticDiagnostics(source)) {
      if (REPORTED_CODES.has(diagnostic.code)) {
        errors.push(`${file}: TS${diagnostic.code} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`);
      }
    }
  }
  return errors;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-8817C282502B-PROOF',
    title: 'Release-loop environment fixtures retain required types',
    async run(ctx) {
      const check = releaseLoopTypeScenarios.find(scene => scene.id === 'GOAL-MAIN-TYPES-E1384972AEB9-PROOF');
      if (!check) return simWorldFailure('release-loop TypeScript check is missing');
      return check.run(ctx);
    },
  },
  {
    id: 'GOAL-MAIN-TYPES-8817C282502B-PROOF',
    title: 'Release-loop test files provide NODE_ENV on ProcessEnv and typecheck cleanly',
    async run(ctx) {
      // 1 · Verify no weakened product types, no changed compiler settings, and no type-escape tokens.
      const contractProblem = checkProductContracts();
      ctx.recorder.event('main-types.contract', { ok: contractProblem === null });
      if (contractProblem !== null) {
        return simWorldFailure(contractProblem, 'contract-violation');
      }

      // 2 · Typecheck the four release-loop test files against their real product signatures and Next's ambient ProcessEnv.
      const diagnostics = reportedTypeDiagnostics();
      ctx.recorder.event('main-types.typecheck', {
        files: TEST_FILES.length,
        diagnostics: diagnostics.length,
        sample: diagnostics.slice(0, 5),
      });
      if (diagnostics.length !== 0) {
        return simWorldFailure(
          `reported ProcessEnv diagnostics remain (${diagnostics.length}): ${diagnostics.slice(0, 3).join(' | ')}`,
          'reported-process-env-diagnostics',
        );
      }

      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 1 });
      return { ok: true };
    },
  },
];
