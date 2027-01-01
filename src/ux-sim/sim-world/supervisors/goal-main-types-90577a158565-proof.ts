import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { simWorldScenarios as affected } from './GOAL-LAND-REPAIR-62354-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-90577A158565-PROOF',
  title: 'Recorder event payload preserves its TypeScript contract',
  async run(ctx) {
    ctx.readProduct('apps/pwa/src/components/terminal/TerminalPanel.tsx');
    ctx.readProduct('apps/pwa/src/components/terminal/TerminalView.tsx');
    const target = readFileSync('src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-62354-PROOF.ts', 'utf8');
    const types = readFileSync('src/ux-sim/sim-world/types.ts', 'utf8');
    const parsedTypes = ts.createSourceFile('types.ts', types, ts.ScriptTarget.Latest, true);
    const recorder = parsedTypes.statements.find(node => ts.isInterfaceDeclaration(node) && node.name.text === 'SimWorldRecorder');
    if (!recorder) return simWorldFailure('SimWorldRecorder declaration missing');
    if (!ts.isInterfaceDeclaration(recorder)) return simWorldFailure('SimWorldRecorder is not an interface');
    const event = recorder.members.find(node => node.name && ts.isIdentifier(node.name) && node.name.text === 'event');
    if (!event) return simWorldFailure('SimWorldRecorder.event declaration missing');
    const parsedTarget = ts.createSourceFile('target.ts', target, ts.ScriptTarget.Latest, true);
    const body = parsedTarget.statements.filter(node => !ts.isImportDeclaration(node)).map(node => node.getFullText(parsedTarget)).join('\n');
    // Type-check the actual target and actual recorder declaration, stubbing only unrelated scene dependencies.
    const source = `interface SimWorldRecorder { ${event.getText(parsedTypes)} }\ninterface SimWorldScenario { id: string; title: string; run(ctx: { recorder: SimWorldRecorder }): Promise<{ ok: boolean }>; }\ndeclare const desktopScenarios: readonly SimWorldScenario[];\ndeclare function simWorldFailure(message: string): { ok: false };\n${body}`;
    const options: ts.CompilerOptions = { strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022, types: [] };
    const host = ts.createCompilerHost(options);
    const original = host.getSourceFile.bind(host);
    host.getSourceFile = (name, version, onError, create) => name === 'target.ts' ? ts.createSourceFile(name, source, version, true) : original(name, version, onError, create);
    const program = ts.createProgram(['target.ts'], options, host);
    const diagnostics = ts.getPreEmitDiagnostics(program).filter(d => d.file?.fileName === 'target.ts');
    if (diagnostics.length !== 0) return simWorldFailure(`TypeScript target diagnostics: ${diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; ')}`);
    const outcome = await affected[0]!.run(ctx);
    if (!outcome.ok) return outcome;
    ctx.recorder.event('main-types.recorder-contract', { diagnostics: 0, runtime: 'pass' });
    return { ok: true };
  },
}];
