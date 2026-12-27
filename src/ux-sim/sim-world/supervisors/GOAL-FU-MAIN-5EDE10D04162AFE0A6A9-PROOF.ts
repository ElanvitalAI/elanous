import ts from 'typescript';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const file = resolve(repo, 'src/ux-sim/sim-world/desktop/onboard-elevate-wsl.sim.test.ts');
const marker = "readProduct: () => { throw new Error('Unexpected product read'); }, ";

export function hasMutationAnchor(source: string): boolean {
  return source.split(marker).length === 2;
}

// Check only diagnostics in the actual test file. Its imports are resolved normally;
// the second program changes only the compiler's in-memory view of that file.
function diagnostics(source: string): readonly ts.Diagnostic[] {
  const options: ts.CompilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, skipLibCheck: true,
    types: ['bun-types'], noEmit: true };
  const host = ts.createCompilerHost(options);
  const read = host.readFile.bind(host);
  host.readFile = name => resolve(name) === file ? source : read(name);
  const program = ts.createProgram([file], options, host);
  const testFile = program.getSourceFile(file);
  if (!testFile) throw new Error('TypeScript did not load the test file');
  return [...program.getSyntacticDiagnostics(testFile), ...program.getSemanticDiagnostics(testFile)];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-5EDE10D04162AFE0A6A9-PROOF',
  title: 'The WSL test typechecks and the missing readProduct regression is detected',
  async run(ctx) {
    const source = readFileSync(file, 'utf8');
    if (!hasMutationAnchor(source)) return { ok: false, reason: 'mutation-anchor-missing-or-ambiguous', diff: 'Expected exactly one readProduct fixture.' };
    const actual = diagnostics(source);
    if (actual.length) return { ok: false, reason: 'test-typecheck-failed', diff: ts.formatDiagnostics(actual, { getCanonicalFileName: x => x, getCurrentDirectory: () => repo, getNewLine: () => '\n' }) };
    const removed = diagnostics(source.replace(marker, ''));
    const regression = removed.some(d => d.code === 2345 && ts.flattenDiagnosticMessageText(d.messageText, ' ').includes("Property 'readProduct' is missing"));
    if (!regression) return { ok: false, reason: 'regression-not-detected', diff: `Observed diagnostic codes: ${removed.map(d => d.code).join(', ')}` };
    const child = Bun.spawn([process.execPath, 'test', file], { cwd: repo, stdout: 'pipe', stderr: 'pipe' });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    const output = stdout + stderr;
    if (code !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) return { ok: false, reason: 'test-run-failed', diff: output || `Exit code ${code}, no output` };
    ctx.recorder.event('wsl-test-typecheck', { diagnostics: 0, removedReadProduct: 'TS2345: missing readProduct', testPass: 1, testFail: 0 });
    return { ok: true };
  },
}];
