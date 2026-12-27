import ts from 'typescript';
import { fileURLToPath } from 'node:url';
import { withoutFinalSupplement } from '../../../core-turn/final-supplement.js';
import type { LLMMessage } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-729379B5E9E2-PROOF',
  title: 'Final supplement compiles under ES2022 and keeps the last text semantics',
  async run({ recorder }) {
    // Isolate this source from the rest of the project while retaining the ES2022 strict compiler contract.
    const file = fileURLToPath(new URL('../../../core-turn/final-supplement.ts', import.meta.url));
    const dependency = fileURLToPath(new URL('../../../llm.ts', import.meta.url));
    const options: ts.CompilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, types: [], skipLibCheck: true, noEmit: true };
    const host = ts.createCompilerHost(options);
    const read = host.readFile.bind(host);
    host.readFile = name => name === dependency ? "export type LLMMessage = {role: string; content: string | ({type: 'text'; text: string} | {type: 'tool_use'; id: string})[]};" : read(name);
    const diagnostics = ts.getPreEmitDiagnostics(ts.createProgram([file], options, host));
    const input: LLMMessage[] = [{ role: 'assistant', content: [{ type: 'text', text: 'Earlier' }, { type: 'tool_use', id: 'a', name: 'Read', input: {} }, { type: 'text', text: 'Answer\nNotes' }] }];
    const output = withoutFinalSupplement(input, { answer: 'Answer', supplement: 'Notes', finalText: 'Answer\nNotes' });
    const expected = [{ role: 'assistant', content: [{ type: 'text', text: 'Earlier' }, { type: 'tool_use', id: 'a', name: 'Read', input: {} }, { type: 'text', text: 'Answer' }] }];
    const typeErrors = diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
    const pass = typeErrors.length === 0 && JSON.stringify(output) === JSON.stringify(expected);
    recorder.event('done-when', { typeErrors, output, pass });
    return pass ? { ok: true } : { ok: false, diff: `expected no ES2022 diagnostics and preserved last text; got ${JSON.stringify({ typeErrors, output })}` };
  },
}];
