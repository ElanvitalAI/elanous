// GOAL-MAIN-TYPES-03F3DDD31932-PROOF — Main has no NODE_ENV TS2741 errors in browser-spaces and release-loop gate tests
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const id = 'GOAL-MAIN-TYPES-03F3DDD31932-PROOF';

const REPORTED_FILES = [
  'apps/desktop/src/browser-spaces.ts',
  'scripts/release-loop/gate-host-mirror.test.ts',
  'scripts/release-loop/gate-ledger-hq-failclosed-all-gates-resume-sim.test.ts',
  'scripts/release-loop/gate-baseline-receipt.test.ts',
] as const;

function runTsgoOnReported(): { status: number | null; error?: string; output: string } {
  const result = spawnSync(
    join(repo, 'node_modules/.bin/tsgo'),
    [
      '--ignoreConfig',
      '--noEmit',
      '--strict',
      '--skipLibCheck',
      '--target',
      'es2022',
      '--module',
      'esnext',
      '--moduleResolution',
      'bundler',
      join(repo, 'types/next-process-env-mirror.d.ts'),
      ...REPORTED_FILES.map((file) => join(repo, file)),
    ],
    { cwd: repo, encoding: 'utf8', timeout: 180_000, maxBuffer: 16 * 1024 * 1024 },
  );
  return {
    status: result.status,
    error: result.error?.message,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  };
}

function browserSpacesNodeEnvDiagnostics(source: string): readonly ts.Diagnostic[] {
  const target = resolve(repo, 'apps/desktop/src/browser-spaces.ts');
  const nextMirror = resolve(repo, 'types/next-process-env-mirror.d.ts');
  const options: ts.CompilerOptions = {
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: ['bun-types'],
    esModuleInterop: true,
  };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (file, languageVersion, onError, shouldCreateNewSourceFile) =>
    resolve(file) === target
      ? ts.createSourceFile(file, source, languageVersion, true)
      : getSourceFile(file, languageVersion, onError, shouldCreateNewSourceFile);
  const program = ts.createProgram([nextMirror, target], options, host);
  const file = program.getSourceFile(target);
  if (!file) throw new Error('browser-spaces.ts could not be loaded');
  return program.getSemanticDiagnostics(file);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id,
    title: 'Main has no NODE_ENV TS2741 errors in browser-spaces and release-loop gate tests',
    async run(ctx) {
      const tsgo = runTsgoOnReported();
      if (tsgo.error) {
        return simWorldFailure(`C1 tsgo invocation failed: ${tsgo.error}`, 'tsgo-exec-error');
      }
      const lines = tsgo.output.split(/\r?\n/);
      const reportedErrors = lines.filter((line) =>
        REPORTED_FILES.some((file) => line.includes(file)) && line.includes('error TS'),
      );
      ctx.recorder.event('typecheck.reported', {
        files: REPORTED_FILES.length,
        reportedErrorCount: reportedErrors.length,
      });
      if (reportedErrors.length > 0) {
        return simWorldFailure(
          `C1/U1 reported files still have TS errors: ${reportedErrors.join(' | ')}`,
          'reported-type-errors',
        );
      }

      // Check no forbidden suppressions or weaker casts were introduced in the repaired files.
      for (const rel of REPORTED_FILES) {
        const text = readFileSync(join(repo, rel), 'utf8');
        if (/@ts-ignore|as unknown as|:\s*any\b/.test(text)) {
          return simWorldFailure(`C1 forbidden type suppression/any in ${rel}`, 'forbidden-suppression');
        }
      }

      // E1: Removing the repair from browser-spaces.ts brings back the NODE_ENV error.
      const browserSpaces = readFileSync(join(repo, 'apps/desktop/src/browser-spaces.ts'), 'utf8');
      const mutated = browserSpaces.replace(
        'detectLocale({ ...process.env, ELANOUS_LANG: process.env.ELANOUS_LANG || appLocale || \'en\' })',
        'detectLocale({ ELANOUS_LANG: process.env.ELANOUS_LANG || appLocale || \'en\' })',
      );
      if (mutated === browserSpaces) {
        return simWorldFailure('E1 mutation did not match browser-spaces.ts stripLocale call', 'mutation-noop');
      }
      const diagnostics = browserSpacesNodeEnvDiagnostics(mutated);
      const nodeEnvMissing = diagnostics.filter((d) =>
        ts.flattenDiagnosticMessageText(d.messageText, ' ').includes('NODE_ENV'),
      );
      ctx.recorder.event('typecheck.mutation', {
        diagnostics: diagnostics.map((d) => d.code),
        nodeEnvMissing: nodeEnvMissing.length,
      });
      if (nodeEnvMissing.length === 0) {
        return simWorldFailure('E1 expected NODE_ENV TS2741/TS2345 error when repair is removed', 'mutation-not-red');
      }

      return { ok: true };
    },
  },
];
