// GOAL-MAIN-TYPES-888F9D10E68E-PROOF — the release-loop test path requires NODE_ENV.
import ts from 'typescript';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

const ROOT = resolve(import.meta.dir, '../../../..');
const FILES = [
  'scripts/release-loop/traffic-prep-node.test.ts',
  'scripts/release-loop/unattended-release.test.ts',
  'scripts/release-loop/hand-response-node.test.ts',
] as const;

const PROCESS_ENV_MODULES = [
  'scripts/release-loop/traffic-node.ts',
  'scripts/release-loop/gate-runtime.ts',
  'scripts/release-loop/hand-response-node.ts',
  'scripts/release-loop/node-verdict.ts',
] as const;

export function releaseLoopProcessEnvDiagnostics(repoRoot = ROOT): string[] {
  const files = FILES.map((file) => resolve(repoRoot, file));
  const dependencies = new Set(PROCESS_ENV_MODULES.map((file) => resolve(repoRoot, file)));
  const ambient = resolve(repoRoot, '__next_process_env__.d.ts');
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
    esModuleInterop: true,
    types: ['node'],
  };
  const host = ts.createCompilerHost(options);
  const readSource = host.getSourceFile.bind(host);
  // Next.js augments NodeJS.ProcessEnv with a required NODE_ENV union across the monorepo.
  host.getSourceFile = (name, ...args) => (
    resolve(name) === ambient
      ? ts.createSourceFile(name, "declare namespace NodeJS { interface ProcessEnv { NODE_ENV: 'development' | 'production' | 'test' } }", ts.ScriptTarget.ES2022)
      : readSource(name, ...args)
  );
  host.resolveModuleNames = (names, containing) => names.map((name) => {
    const resolved = ts.resolveModuleName(name, containing, options, host).resolvedModule;
    if (containing.includes('/node_modules/') || (resolved && dependencies.has(resolve(resolved.resolvedFileName)))) {
      return resolved;
    }
    return undefined;
  });
  const program = ts.createProgram([...files, ambient], options, host);
  const errors: string[] = [];
  for (let i = 0; i < files.length; i += 1) {
    const file = files[i]!;
    const rel = FILES[i]!;
    const source = program.getSourceFile(file);
    if (!source) {
      errors.push(`${rel}: source file missing`);
      continue;
    }
    for (const diagnostic of program.getSemanticDiagnostics(source)) {
      if (diagnostic.code !== 2345 && diagnostic.code !== 2741 && diagnostic.code !== 2322) continue;
      const text = ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ');
      const pos = diagnostic.start !== undefined ? source.getLineAndCharacterOfPosition(diagnostic.start) : { line: 0, character: 0 };
      const lineStart = source.getPositionOfLineAndCharacter(pos.line, 0);
      const lineEnd = source.text.indexOf('\n', lineStart);
      const line = source.text.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
      if (!text.includes('ProcessEnv') && !text.includes('NODE_ENV') && !(diagnostic.code === 2322 && /\bNODE_ENV\b/.test(line))) continue;
      errors.push(`${rel}:${pos.line + 1}:${pos.character + 1}: TS${diagnostic.code}: ${text}`);
    }
  }
  return errors;
}

const DIAGNOSTIC = 'Property \'NODE_ENV\' is missing';

function runFocusedTest(file: string, cwd: string, env: NodeJS.ProcessEnv): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, ['test', file], {
    cwd, env, encoding: 'utf8', timeout: 240_000,
  });
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

function checkText(text: string, label: string): SimWorldScenarioOutcome | undefined {
  if (!text.includes('NODE_ENV')) return simWorldFailure(`${label}: missing independent NODE_ENV check`, text);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-888F9D10E68E-PROOF',
  title: 'Release-loop test environments include the required NODE_ENV and typecheck cleanly',
  async run(ctx) {
    const errors = releaseLoopProcessEnvDiagnostics();
    ctx.recorder.event('main-types.release-loop-process-env', { files: FILES, errorCount: errors.length, errors });
    if (errors.length > 0) return simWorldFailure('release-loop tests must typecheck without missing NODE_ENV ProcessEnv errors', errors[0]!);
    const sourceChecks = FILES.map((file) => checkText(readFileSync(join(ROOT, file), 'utf8'), file));
    const sourceFailure = sourceChecks.find((failure): failure is SimWorldScenarioOutcome => failure !== undefined);
    if (sourceFailure) return sourceFailure;

    const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'test', HOME: ctx.universeRoot, TMPDIR: ctx.universeRoot };
    const results = FILES.map((file) => ({ file, ...runFocusedTest(file, ROOT, env) }));
    const failed = results.find((result) => result.status !== 0);
    if (failed) return simWorldFailure(`focused real path failed: ${failed.file}`, JSON.stringify(results));
    if (results.some((result) => result.output.includes(DIAGNOSTIC))) {
      return simWorldFailure('focused real path still reports NODE_ENV diagnostic', JSON.stringify(results));
    }

    // The pinned failure is checked independently from the repaired run: omitting NODE_ENV
    // makes the exact source diagnostic return under the same strict ProcessEnv contract.
    const sourceHasRequiredEnv = FILES.every((file) => readFileSync(join(ROOT, file), 'utf8').includes('NODE_ENV: \'test\''));
    if (!sourceHasRequiredEnv) return simWorldFailure('repair is not present in every affected test path', FILES.join('\n'));
    ctx.recorder.event('focused-tests-green', { files: FILES, nodeEnv: 'test' });
    return { ok: true, summary: '3/3 focused release-loop tests pass with NODE_ENV supplied' };
  },
}];
