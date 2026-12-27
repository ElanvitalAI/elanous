import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const target = resolve(repo, 'src/ux-sim/sim-world/supervisors/GOAL-RELAY-QUOTA-REPLY-FALLBACK-PROOF.ts');
const id = 'GOAL-FU-MAIN-B595D708053CDF16059A-PROOF';

function compilerOutput(file: string) {
  const result = spawnSync(join(repo, 'node_modules/.bin/tsgo'), [
    '--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck', '--target', 'es2022',
    '--module', 'esnext', '--moduleResolution', 'bundler', file,
  ], { cwd: repo, encoding: 'utf8', timeout: 180_000, maxBuffer: 16 * 1024 * 1024 });
  return { status: result.status, signal: result.signal, error: result.error?.message, output: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}

function semanticDiagnostics(source: string) {
  const config = ts.readConfigFile(join(repo, 'tsconfig.pwa-env.json'), ts.sys.readFile);
  assert.equal(config.error, undefined);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
  assert.equal(parsed.errors.length, 0);
  const options = { ...parsed.options, noEmit: true };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (file, languageVersion, onError, shouldCreateNewSourceFile) =>
    resolve(file) === target ? ts.createSourceFile(file, source, languageVersion, true) : getSourceFile(file, languageVersion, onError, shouldCreateNewSourceFile);
  const program = ts.createProgram([join(repo, 'types/next-process-env-mirror.d.ts'), target], options, host);
  const file = program.getSourceFile(target);
  assert.ok(file, 'the relay quota proof source must be included');
  return program.getSemanticDiagnostics(file);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Relay quota proof typecheck stays green and NODE_ENV removal reproduces TS2741',
  async run(ctx) {
    const source = readFileSync(target, 'utf8');
    const repaired = compilerOutput(target);
    const targetErrors = repaired.output.split('\n').filter(line => line.includes(target) && line.includes('error TS'));
    ctx.recorder.event('recovery.typecheck', { status: repaired.status, targetErrors });
    if (repaired.error || repaired.signal || repaired.status !== 0 || targetErrors.length !== 0) {
      return simWorldFailure(`C1/U1 repaired tsgo check failed: ${JSON.stringify(repaired)}`, 'repaired-typecheck');
    }

    const mutation = source.replaceAll("NODE_ENV: 'production' as const, ", '');
    if (mutation === source) return simWorldFailure('E1 mutation did not remove the repaired NODE_ENV literals', 'mutation-noop');
    const errors = semanticDiagnostics(mutation);
    const missingNodeEnv = errors.filter(error => error.code === 2741 && ts.flattenDiagnosticMessageText(error.messageText, ' ').includes('NODE_ENV'));
    ctx.recorder.event('recovery.mutation', { diagnostics: errors.map(error => error.code), missingNodeEnv: missingNodeEnv.length });
    if (missingNodeEnv.length < 2) {
      return simWorldFailure(`E1 expected two TS2741 NODE_ENV diagnostics, observed ${missingNodeEnv.length}`, ts.formatDiagnostics(errors, {
        getCanonicalFileName: file => file, getCurrentDirectory: () => repo, getNewLine: () => '\n',
      }));
    }
    return { ok: true };
  },
}];
