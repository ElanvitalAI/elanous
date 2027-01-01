import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as desktop } from '../desktop/rtcu-reversible-computer-next.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const fixture = join(root, 'src/ux-sim/sim-world/desktop/rtcu-reversible-computer-next.sim.test.ts');

function diagnosticHasCode(diagnostic: ts.Diagnostic, code: number): boolean {
  function chain(message: string | ts.DiagnosticMessageChain): boolean {
    return typeof message !== 'string' && (message.code === code || (message.next ?? []).some(chain));
  }
  return diagnostic.code === code || chain(diagnostic.messageText);
}

/** Compile the real fixture, then compile an in-memory version with the repaired property removed. */
export function checkFixture(): void {
  const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
  assert.equal(config.error, undefined, 'TypeScript configuration must be readable');
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  assert.equal(parsed.errors.length, 0, 'TypeScript configuration must be valid');
  assert.equal(parsed.options.strict, true);
  const options = { ...parsed.options, noEmit: true, incremental: false, composite: false };
  const source = readFileSync(fixture, 'utf8');
  const property = /readProduct:\s*productReader\(resolve\(import\.meta\.dir,\s*['"]\.\.\/\.\.\/\.\.\/\.\.['"]\),\s*recorder,\s*new Set\(\)\),\s*/u;
  const stripped = source.replace(property, '');
  assert.notEqual(stripped, source, 'negative control must remove the real readProduct property');
  const host = ts.createCompilerHost(options);
  const baseGetSourceFile = host.getSourceFile.bind(host);
  const program = ts.createProgram([fixture], options, host);
  const real = program.getSourceFile(fixture);
  assert.ok(real, 'fixture must be loaded');
  const actual = program.getSemanticDiagnostics(real);
  assert.equal(actual.length, 0, ts.formatDiagnostics(actual, { getCanonicalFileName: x => x, getCurrentDirectory: () => root, getNewLine: () => '\n' }));
  const mutantHost: ts.CompilerHost = {
    ...host,
    getSourceFile(file, languageVersion, onError, createNewSourceFile) {
      if (resolve(file) === fixture) return ts.createSourceFile(file, stripped, languageVersion, true);
      return baseGetSourceFile(file, languageVersion, onError, createNewSourceFile);
    },
  };
  const mutant = ts.createProgram([fixture], options, mutantHost, program);
  const mutantFile = mutant.getSourceFile(fixture);
  assert.ok(mutantFile, 'negative-control fixture must be loaded');
  const missing = mutant.getSemanticDiagnostics(mutantFile).find(d => diagnosticHasCode(d, 2741));
  assert.ok(missing, 'removing readProduct must produce TS2741');
  assert.match(ts.flattenDiagnosticMessageText(missing.messageText, ' '), /Property 'readProduct' is missing/u);
}

export async function runProof(ctx: SimWorldScenarioContext, check: () => void = checkFixture) {
  try {
    check();
    const result = await desktop[0]!.run(ctx);
    if (!result.ok) return result;
    ctx.recorder.event('read-product.type-contract', { fixture: 'rtcu-reversible-computer-next.sim.test.ts', diagnostic: 2741, negativeControl: true });
    return { ok: true as const };
  } catch (error) {
    return simWorldFailure('readProduct type contract could not be verified', String(error));
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-ABF8219652C602546BF4-REST-REMAINING',
  title: 'The reversible computer fixture supplies the required product reader',
  run: runProof,
}];
