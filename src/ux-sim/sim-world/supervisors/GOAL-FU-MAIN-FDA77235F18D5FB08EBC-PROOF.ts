// GOAL-FU-MAIN-FDA77235F18D5FB08EBC — the recorded TS2367 failure stays fixed,
// and removing the literal-comparison repair restores the exact compiler failure.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const targetRelative = 'src/ux-sim/sim-world/fleet/harvest-settled-keyed-by-head.ts';
const target = resolve(root, targetRelative);

type Diagnostic = { code: number; message: string };

// A full compiler program holds the target's transitive import graph. Dispose of it
// at the process boundary before checking the negative control or the next engine.
async function diagnosticsFor(text: string): Promise<readonly Diagnostic[]> {
  const child = Bun.spawn([process.execPath, import.meta.path], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  child.stdin.write(JSON.stringify({ text }));
  child.stdin.end();
  const timeout = setTimeout(() => child.kill(), 120_000);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (exitCode !== 0) throw new Error(`Compiler process failed (${exitCode}): ${stderr}`);
    const diagnostics: unknown = JSON.parse(stdout);
    if (!Array.isArray(diagnostics) || !diagnostics.every(d => typeof d?.code === 'number' && typeof d?.message === 'string')) throw new Error('Invalid compiler output');
    return diagnostics as Diagnostic[];
  } finally {
    clearTimeout(timeout);
  }
}

const ts2367 = (diagnostics: readonly Diagnostic[]) => diagnostics.filter(diagnostic => diagnostic.code === 2367);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-FDA77235F18D5FB08EBC-PROOF',
  title: 'The harvest sim has no TS2367 literal comparison, and reverting its repair brings it back',
  async run(ctx) {
    try {
      const source = readFileSync(target, 'utf8');
      const repairedMarkers = [
        'const readCount = (): number => reads;',
        'if (readCount() !== 2 ||',
        'if (readCount() !== 3 ||',
      ];
      if (!repairedMarkers.every(marker => source.includes(marker))) {
        return simWorldFailure('the main source does not contain the independent literal comparison repair', targetRelative);
      }

      const mainDiagnostics = ts2367(await diagnosticsFor(source));
      ctx.recorder.event('fda77235f18d5fb08ebc.main', { ts2367: mainDiagnostics.length });
      if (mainDiagnostics.length !== 0) {
        return simWorldFailure(`main still has TS2367 diagnostics: ${mainDiagnostics.map(diagnostic => diagnostic.message).join('; ')}`);
      }

      const reverted = source
        .replace('    const readCount = (): number => reads;\n', '')
        .replace('readCount() !== 2', 'reads !== 2')
        .replace('readCount() !== 3', 'reads !== 3');
      const revertedDiagnostics = ts2367(await diagnosticsFor(reverted));
      ctx.recorder.event('fda77235f18d5fb08ebc.reverted', { ts2367: revertedDiagnostics.length });
      if (revertedDiagnostics.length === 0) {
        return simWorldFailure('taking out the repair did not restore TS2367', 'expected the recorded literal comparison failure');
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`Typecheck failed: ${String(error)}`, 'compiler');
    }
  },
}];

if (import.meta.main) {
  const { text } = await Bun.stdin.json() as { text: string };
  if (typeof text !== 'string') throw new Error('Expected string source text');
  const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, ' '));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  if (parsed.errors.length || parsed.options.strict !== true) throw new Error('Invalid or non-strict TypeScript configuration');
  const source = ts.createSourceFile(target, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const host = ts.createCompilerHost(parsed.options);
  const original = host.getSourceFile.bind(host);
  host.getSourceFile = (file, ...args) => file === target ? source : original(file, ...args);
  const program = ts.createProgram([target], { ...parsed.options, noEmit: true, incremental: false, composite: false }, host);
  console.log(JSON.stringify([...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]
    .map(d => ({ code: d.code, message: ts.flattenDiagnosticMessageText(d.messageText, ' ') }))));
}
