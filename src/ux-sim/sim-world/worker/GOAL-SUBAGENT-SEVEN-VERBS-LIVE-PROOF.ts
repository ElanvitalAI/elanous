import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runM1 } from '../../../../scripts/hetero-m1-live.js';
import { dispatchAgent } from '../../../skills/tools/agent.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { graphSubagentDoor } from '../../../graph-runner/body-handler.js';
import type { GraphRunOptions } from '../../../graph-runner/runner-types.js';
import { resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { taDecideHandler } from '../../../graph-runner/ta-decide-make-handlers.js';
import { taRememberHandler } from '../../../graph-runner/ta-remember-handler.js';
import { createTaExecuteHandler } from '../../../graph-runner/ta-execute-handler.js';
import { watchUnitOutput } from '../../../../scripts/graph-units/verbs/watch.js';
import { researchUnitOutput } from '../../../../scripts/graph-units/verbs/research.js';
import { plainDraft, plainGate, plainReview } from '../../../../scripts/graph-units/verbs/plain-dir.js';
import { buildMakeDocOutput, buildVerifyEnvelope, buildVerifyOutput, unpackMakeDocEnvelope } from '../../../../scripts/graph-units/verbs-envelope.js';
function fixture(root: string) {
  const graphDeps: GraphRunOptions['deps'] = {
    root, memoryIdentity: { memberId: 'synthetic-member', universe: 'test', provenance: 'sim' },
    inProcessHandlers: { 'ta-decide': taDecideHandler, 'ta-remember': taRememberHandler,
      'ta-execute': createTaExecuteHandler({ executors: { 'trigger.revive': request => {
        return { ok: true, result: 'Synthetic trigger revived', evidence: { applied: true }, undo: request.undo };
      } } }) },
    async runBash(command, options) {
      const ctx = JSON.parse(readFileSync(options.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
      let value: unknown;
      if (command.includes('/verbs/watch.ts')) value = await watchUnitOutput(ctx.input);
      else if (command.includes('/verbs/research.ts')) value = await researchUnitOutput(ctx.input.ask, async topic => ({
        topic, skill: 'OmniSearch', ok: true, output: 'Synthetic source https://example.org/source', metadata: {}, startedAt: '', finishedAt: '', durationMs: 0,
      }));
      else if (command.includes('make-doc-input')) value = unpackMakeDocEnvelope(ctx.input);
      else if (command.includes('make-doc-output')) value = buildMakeDocOutput(ctx);
      else if (command.includes('verify-envelope')) {
        value = buildVerifyEnvelope(ctx);
      } else if (command.includes('verify-output ')) value = buildVerifyOutput(ctx, ctx.nodeId);
      else if (command.includes('headless-goal-loop.ts')) value = await plainDraft(ctx, ctx.outputs.prepare.goal, {
        brain: async (_prompt, cwd) => { writeFileSync(join(cwd, 'fixture.md'), '# Ready'); return { ok: true, reply: 'Fixture written' }; },
      });
      else if (command.includes('verify-stage.ts')) value = command.endsWith(' gate') ? plainGate(ctx)
        : await plainReview(ctx, ctx.input.ask, { brain: async () => ({ ok: true, reply: '{"verdict":"pass","must-fix":[],"summary":"Fixture checked"}' }) });
      else throw new Error('Unexpected recipe: ' + command);
      return { exitCode: 0, stdout: JSON.stringify(value), stderr: '' };
    },
  };
  return graphDeps;
}
const prefix = 'SUBAGENT-SEVEN-VERBS';
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-SUBAGENT-SEVEN-VERBS-LIVE-PROOF', edge: 'happy' },
  { id: prefix + '-UNDECLARED', edge: 'undeclared' },
  { id: prefix + '-NO-MEMBER', edge: 'member' },
  { id: prefix + '-BRAIN-FAILURE', edge: 'brain' },
].map(({ id, edge }) => ({ id, title: `M1 subagent ${edge}: persisted unit receipts and bounded capabilities`, async run(ctx) {
  const root = join(ctx.universeRoot, edge); mkdirSync(root, { recursive: true });
  const lines: string[] = [];
  const graphDeps = fixture(root);
  if (edge === 'member') delete graphDeps.memoryIdentity;
  let denied = '';
  const folders = new Set<string>();
  const door = graphSubagentDoor(async (_args, opts) => {
    const catalog = opts.buildChildToolCatalog!(opts.cwd!);
    if (catalog.workingDirectory !== opts.cwd || catalog.specs.length !== 1) throw new Error('Unscoped verb catalog');
    folders.add(opts.cwd!);
    const name = catalog.specs[0]!.name;
    let called = false;
    const provider: LLMProvider = {
      name: 'fake', defaultModel: 'fake-model', available: () => true, async *chat() {},
      async *streamChat(_messages, options) {
        if (options?.tools?.length !== 1 || options.tools[0]?.name !== name) throw new Error('Implicit tools escaped capability scope: ' + JSON.stringify(options?.tools?.map(t => t.name)));
        if (edge === 'brain' && name.includes('Research')) throw new Error('Synthetic provider disconnected mid-verb');
        if (!called) {
          called = true;
          yield { type: 'tool_call', id: 'unit-call', name: edge === 'undeclared' && name.includes('Execute') ? 'Network' : name, args: {} } as LLMStreamEvent;
        } else yield { type: 'text', delta: 'Completed the requested unit.' };
      },
    };
    return dispatchAgent(_args, { ...opts, provider,
      buildChildToolCatalog: cwd => {
        const scoped = opts.buildChildToolCatalog!(cwd);
        return { ...scoped, dispatch: async (tool, args) => {
          try { return await scoped.dispatch(tool, args); }
          catch (e) { denied = String(e); throw e; }
        } };
      },
    });
  }, { available: () => false } as any, {}, () => 0);
  try {
    let error = '';
    try { await runM1({ configDir: root, universe: 'test', from: 'sim', body: 'subagent' }, {
      graphDeps, subagentDoor: door, cli: async () => '', log: line => lines.push(line),
    }); } catch (e) { error = String(e); }
    const receipts = [...new Bun.Glob('**/verb.*.json').scanSync(root)].map(file => JSON.parse(readFileSync(join(root, file), 'utf8')));
    if (receipts.length !== 7 || receipts.some(r => r.body?.kind !== 'subagent' || !r.runId)
      || receipts.filter(r => r.ended === 'error').length !== (edge === 'happy' ? 0 : 1)) throw new Error('Missing or incorrect persisted receipts');
    const done = lines.filter(l => l.endsWith('receipt=done'));
    if (folders.size !== 7 || lines.filter(l => l.includes('receipt=')).length !== 7) throw new Error('Missing seven body invocations/receipts');
    if (edge === 'happy' && (error || done.length !== 7)) throw new Error(lines.join('\n'));
    if (edge !== 'happy' && (!error || done.length !== 6)) throw new Error(lines.join('\n'));
    if (edge === 'undeclared') denied = lines.find(l => l.startsWith('execute\t')) ?? denied;
    if (edge === 'undeclared' && (!denied.includes('Undeclared verb tool refused: Network') || denied.includes('\n')))
      throw new Error('Missing single-line tool refusal');
    if (edge === 'member' && !lines.some(l => l.startsWith('remember\t') && l.includes('verified member session'))) throw new Error('Unauthenticated remember passed');
    if (edge === 'brain' && (!lines.some(l => l.includes('Synthetic provider disconnected'))
      || !lines.some(l => l.startsWith('decide\t') && l.endsWith('receipt=done')))) throw new Error('Provider reason or continuation lost');
    ctx.recorder.event('m1.subagent', { edge, lines, denied });
    return { ok: true };
  } catch (e) { return simWorldFailure(String(e), 'Seven terminal receipts with the expected failure boundary'); }
  finally { resetElanousConfigDir(); }
} }));
