import { readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript';
import { join } from 'node:path';
import { playWeave } from '../../../graph-v2/play/play.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const yaml = `apiVersion: elanous.dev/graph/v2
graph: { id: message-preview, version: 1.0.0, layer: flow, purpose: Preview a message }
loop: { root: workflow, stage: live, trigger: { events: [message.requested] } }
entry: send
nodes:
  - { id: send, type: notify, requires: notify.channel@1, with: { channel: team, text: "Hello from the draft" } }
edges:
  - { from: send, on: outcome, map: { ok: done, fail: failed } }
terminal: [done, failed]
`;
const guarded = yaml.replace('entry: send', 'entry: ask').replace('nodes:\n', 'nodes:\n  - { id: ask, type: hitl, hitl: { options: [{ key: y, exit: approved }, { key: N, exit: rejected, default: true }] } }\n').replace('edges:\n', 'edges:\n  - { from: ask, on: outcome, map: { approved: send, rejected: failed } }\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLAY-SHOWS-A-MESSAGE-WITHOUT-SENDING', title: 'Play previews an unapproved message; real starts refuse',
  async run(ctx) {
    // Compile the actual scene return expressions against the actual outcome contract.
    // Strip only imports and the runtime body: dependencies are represented by ambient values,
    // while the original run method and its inferred return type remain intact.
    const filePath = 'src/ux-sim/sim-world/graph/play-shows-a-message-without-sending.ts';
    const source = ts.createSourceFile(filePath, readFileSync(filePath, 'utf8'), ts.ScriptTarget.Latest, true);
    const typesPath = 'src/ux-sim/sim-world/types.ts';
    const types = ts.createSourceFile(typesPath, readFileSync(typesPath, 'utf8'), ts.ScriptTarget.Latest, true);
    const names = new Set(['SimWorldFailureUseSimWorldFailure', 'SimWorldBrainTurn', 'SimWorldScenarioOutcome']);
    const declarations = types.statements.filter((s): s is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(s) && names.has(s.name.text));
    const exported = source.statements.filter(ts.isVariableStatement).find(s => s.declarationList.declarations.some(d => d.name.getText(source) === 'simWorldScenarios'));
    if (declarations.length !== 3 || !exported) return { ok: false, diff: 'Expected outcome declarations and scene export' };
    const body = exported.getText(source);
    const start = body.lastIndexOf('    const root = ctx.universeRoot;');
    if (start < 0) return { ok: false, diff: 'Missing scene runtime body' };
    const text = `${declarations.map(d => d.getText(types)).join('\n')}\ninterface SimWorldScenario { run(ctx: { universeRoot: string; recorder: { event(name: string, data: object): void } }): Promise<SimWorldScenarioOutcome>; id: string; title: string }\ndeclare const yaml: string, guarded: string;\ndeclare function join(...parts: string[]): string;\ndeclare function writeFileSync(path: string, data: string): void;\ndeclare function playWeave(options: object): Promise<{ ok: false; error: string } | { ok: true; play: { outputs: {kind: string; body: string}[]; status: string; advice?: string; llmCalls: {live: number} }; detail: {calls: {answer: string}[]} }>;\ndeclare function runGraph(file: string, options: object): Promise<void>;\ndeclare function simWorldFailure(diff: string, reason?: string): SimWorldScenarioOutcome;\nexport const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'check', title: 'check', async run(ctx) {\n${body.slice(start)}`;
    const virtual = '/scene-check.ts';
    const options: ts.CompilerOptions = { strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022 };
    const host = ts.createCompilerHost(options);
    const original = host.getSourceFile.bind(host);
    host.getSourceFile = (name, version, onError, fresh) => name === virtual ? ts.createSourceFile(name, text, version, true) : original(name, version, onError, fresh);
    const diagnostics = ts.getPreEmitDiagnostics(ts.createProgram([virtual], options, host));
    if (diagnostics.length !== 0) return { ok: false, reason: 'Scene outcome does not typecheck', diff: diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('\n') };
    const root = ctx.universeRoot;
    const file = join(root, 'draft.yaml');
    writeFileSync(file, yaml);
    const play = await playWeave({ yaml, root, setOverride: { name: 'event', trigger: { text: 'synthetic event' } } });
    if (!play.ok) return simWorldFailure(play.error, 'Play refused');
    const messages = play.play.outputs.filter(o => o.kind === 'message');
    if (play.play.status !== 'done' || messages.length !== 1 || !messages[0]!.body.includes('Hello from the draft') || !play.play.advice?.includes('send') || play.play.llmCalls.live !== 0 || play.detail.calls.some(c => c.answer !== 'stub' && c.answer !== 'echo'))
      return simWorldFailure(JSON.stringify(play), 'Play did not preview safely');
    for (const options of [{}, { madeByOwner: true, dryRun: true, play: true, deps: { root: join(root, 'other'), beforeNode: () => { throw new Error('first step ran'); } } }] as const) {
      try { await runGraph(file, options); return simWorldFailure('Expected the real start to refuse an unapproved message. Expected approval refusal; real start accepted', 'Real start accepted'); }
      catch (e) { if (!String(e).includes("This step needs a person's approval on every path: send")) return simWorldFailure(String(e), 'Wrong refusal'); }
    }
    const approved = await playWeave({ yaml: guarded, root });
    if (!approved.ok || approved.play.status !== 'needs-human' || approved.play.advice !== undefined)
      return simWorldFailure(JSON.stringify(approved), 'Guarded draft changed');
    ctx.recorder.event('play.preview', { outputs: play.play.outputs, calls: play.detail.calls.length });
    return { ok: true };
  },
}];
