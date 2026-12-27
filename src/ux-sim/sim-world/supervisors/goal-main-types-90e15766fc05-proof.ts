// The type check compiles the actual affected files. Only the worker's unrelated external
// dependencies are substituted to keep this check bounded; the two discriminated unions are real.
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { readSixLinesTable, sixLinesReadiness, writeSixLineReceipt } from '../../../release-loop/rehearsal-six-lines.js';
import { salvagePush, type SalvagePushOps } from '../../../worker/capsule-salvage-push.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function typeErrors(): string[] {
  const test = resolve('src/release-loop/rehearsal-six-lines.test.ts');
  const worker = resolve('src/worker/capsule-salvage-push.ts');
  const options: ts.CompilerOptions = { noEmit: true, strict: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: ['bun-types'] };
  const stubs: Record<string, string> = {
    './body-lease.js': 'export function leaseLostNow(): string | null;',
    './capsule-policy-block.js': 'export function readCapsulePolicyBlock(path: string, key: string): unknown;',
    './child-harness-continue.js': "export interface ChildHarnessContinueResult { readonly state: 'done' | 'blocked' | 'budget'; readonly turns: number; readonly sessionId: string | null; readonly reply: string; readonly reason: string }",
  };
  const host = ts.createCompilerHost(options);
  const original = host.getSourceFile.bind(host);
  const virtual = new Map(Object.entries(stubs).map(([name, text]) => [resolve('src/worker', name.replace('.js', '.sim-stub.d.ts')), text]));
  host.getSourceFile = (name, language, onError, shouldCreateNewSourceFile) => {
    const text = virtual.get(resolve(name));
    return text === undefined ? original(name, language, onError, shouldCreateNewSourceFile) : ts.createSourceFile(name, text, language);
  };
  host.resolveModuleNames = (names, containingFile) => names.map(name => {
    if (resolve(containingFile) === worker && name in stubs) {
      return { resolvedFileName: resolve('src/worker', name.replace('.js', '.sim-stub.d.ts')), extension: ts.Extension.Dts };
    }
    return ts.resolveModuleName(name, containingFile, options, host).resolvedModule;
  });
  const program = ts.createProgram([test, worker], options, host);
  return ts.getPreEmitDiagnostics(program).map(d => {
    const location = d.file && d.start !== undefined ? `${d.file.fileName}:${d.file.getLineAndCharacterOfPosition(d.start).line + 1}` : 'compiler';
    return `${location} TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`;
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-90E15766FC05-PROOF',
  title: 'Main type discriminants stay sound on real paths',
  async run(ctx) {
    const errors = typeErrors();
    if (errors.length) return simWorldFailure(`type diagnostics: ${errors.join('; ')}`);
    const dir = join(ctx.universeRoot, 'receipts');
    const empty = sixLinesReadiness(dir, '0.4.26');
    if (empty.ready !== false || empty.missing.length !== 12) return simWorldFailure('empty table must block with 12 missing lines');
    writeSixLineReceipt(dir, { version: '0.4.26', system: 'mac', line: 'build', at: '2026-12-24T09:00:00Z', evidence: 'real-app:mac/build' });
    const table = readSixLinesTable(dir, '0.4.26');
    if (table.missing.length !== 11 || table.rows[0]?.lines[1]?.measured !== false || table.rows[0].lines[1].cause !== 'unmeasured') return simWorldFailure('measured machine must retain eleven missing lines');
    let body = '';
    let draft: boolean | undefined;
    const ops: SalvagePushOps = {
      git(args) { if (args[0] === 'rev-list') return '1\n'; if (args[0] === 'symbolic-ref') return 'origin/main\n'; return ''; },
      openDraftPr(pr) { body = pr.body; draft = pr.draft; return 'https://example.test/pull/1'; },
    };
    const result = salvagePush({ id: 'proof', goal: 'type proof', baseSha: 'base', end: { state: 'done', turns: 1, sessionId: null, reply: '', reason: 'done without artifact' }, policy: { remote: 'origin', branchPrefix: 'capsule/', titlePrefix: 'salvage:' }, ops, pregate: { green: false, reason: 'synthetic pregate failure' } });
    if (!result.pushed || draft !== true || !body.includes('Draft reason: synthetic pregate failure')) return simWorldFailure(`failed pregate was not retained in draft: ${result.line}`);
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3 });
    return { ok: true };
  },
}];
