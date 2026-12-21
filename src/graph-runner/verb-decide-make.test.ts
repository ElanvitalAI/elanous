// ELAN-V5 S9.c · S9.d — production handler:ta-decide / handler:ta-make: graphs/units/verbs/{decide,make}.yaml run through runGraph
// with the production registry (no custom inProcessHandlers) · providers fail closed · literals only (rule 11).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultProductionInProcessHandlers } from './in-process-registry.js';
import { runGraph } from './runner.js';
import { createArtifactMaker, createBrainDecider, createTaDecideHandler, createTaMakeHandler } from './ta-decide-make-handlers.js';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'verb-decide-make-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });
const DECIDE = join(process.cwd(), 'graphs/units/verbs/decide.yaml');
const MAKE = join(process.cwd(), 'graphs/units/verbs/make.yaml');
const out = (s: { nodes: { output?: unknown }[] }) => JSON.parse(String(s.nodes[0]?.output ?? '{}')) as { outcome: string; result?: Record<string, unknown>; evidence?: Record<string, unknown> };

test('both verbs are registered production handlers', () => {
  const d = defaultProductionInProcessHandlers();
  expect([typeof d['ta-decide'], typeof d['ta-make']]).toEqual(['function', 'function']);
});

test('decide: built-in policy picks the first option whose requirements hold · none → needs-human · unknown decider → failed · approval pause', async () => {
  const options = [{ key: 'rebase', requires: ['mainMoved'] }, { key: 'repair', requires: ['pregateRed'] }, { key: 'wait', requires: ['trainBusy'] }];
  const a = await runGraph(DECIDE, { runId: 'd1', quiet: true, input: { ask: 'what next for PR 4201', context: { options }, prior: { pregateRed: true } }, deps: { root } });
  expect([a.status, a.path, out(a).result]).toEqual(['done', ['decision', 'done'], { decided: true, choice: 'repair', why: 'requires pregateRed met' }]);
  const b = await runGraph(DECIDE, { runId: 'd2', quiet: true, input: { ask: 'x', context: { options }, prior: {} }, deps: { root } });
  expect(b.path).toEqual(['decision', 'needs-human']);
  const c = await runGraph(DECIDE, { runId: 'd3', quiet: true, input: { ask: 'x', context: { options, decider: 'oracle' }, prior: {} }, deps: { root } });
  expect([c.status, c.nodes[0]?.error]).toEqual(['failed', 'ta-decide has no decider named oracle']);
  const e = await runGraph(DECIDE, { runId: 'd4', quiet: true, input: { ask: 'x', context: { options: ['rollback'], requiresApproval: true }, prior: {} }, deps: { root } });
  expect([e.path, out(e).result]).toEqual([['decision', 'needs-human'], { decided: false, proposed: 'rollback', why: 'unconditional option' }]);
});

test('decide: an injected decider is the capability provider · an off-menu choice fails · its costUsd is metered', async () => {
  const h = createTaDecideHandler({ deciders: { voice: () => ({ choice: 'merge-race', why: 'two lands touched the same file', costUsd: 0.02 }), rogue: () => ({ choice: 'force-push', why: 'x' }) } });
  const a = await h({ graphId: 'g', runId: 'r', nodeId: 'n', outputs: {}, input: { ask: 'which recipe', context: { options: ['stale-base', 'merge-race'], decider: 'voice' } } });
  expect([a.outcome, a.result, a.costUsd]).toEqual(['done', { decided: true, choice: 'merge-race', why: 'two lands touched the same file' }, 0.02]);
  const b = await h({ graphId: 'g', runId: 'r', nodeId: 'n', outputs: {}, input: { ask: 'which', context: { options: ['stale-base'], decider: 'rogue' } } });
  expect([b.outcome, b.error]).toEqual(['failed', 'decider rogue chose force-push, which is not an option']);
});

test('make: unknown kind has no maker → failed (fail-closed) · done-when is required', async () => {
  const a = await runGraph(MAKE, { runId: 'm1', quiet: true, input: { ask: 'a release note', context: { kind: 'unknown', doneWhen: ['has-title'] }, prior: {} }, deps: { root } });
  expect([a.status, a.nodes[0]?.error]).toEqual(['failed', 'ta-make has no maker for kind unknown']);
  const b = await runGraph(MAKE, { runId: 'm2', quiet: true, input: { ask: 'a release note', context: { kind: 'doc' }, prior: {} }, deps: { root } });
  expect(b.nodes[0]?.error).toBe('ta-make requires context.doneWhen — a made thing without its check is never done');
});

for (const invalid of [42, '', '   ']) {
  test(`make: refuses the entire doneWhen list containing ${JSON.stringify(invalid)}`, async () => {
    const context = { kind: 'doc', doneWhen: ['non-empty', invalid], params: { content: '# Draft' } };
    const state = await runGraph(MAKE, { quiet: true, input: { ask: 'Save draft', context }, deps: { root } });
    expect(state.status).toBe('failed');
    expect(state.nodes[0]?.error).toContain('context.doneWhen');
  });
}

test('make: an injected maker makes it · a failed check → rework · all checks → done with the ref', async () => {
  let checks: Record<string, boolean> = { 'has-title': true, 'links-ok': false };
  const h = createTaMakeHandler({ makers: { doc: (req) => ({ ok: true, ref: `docs/notes/${req.runId}.md`, checks }) } });
  const in1 = { graphId: 'g', runId: 'r7', nodeId: 'make', outputs: {}, input: { ask: 'a release note', context: { kind: 'doc', doneWhen: ['has-title', 'links-ok'] } } };
  const a = await h(in1);
  expect([a.outcome, a.result]).toEqual(['rework', { made: true, ref: 'docs/notes/r7.md', failedChecks: ['links-ok'] }]);
  checks = { 'has-title': true, 'links-ok': true };
  const b = await h(in1);
  expect([b.outcome, b.result]).toEqual(['done', { made: true, ref: 'docs/notes/r7.md' }]);
});

test('brain simulation GREEN: graph invokes model, parses fenced JSON, records provenance', async () => {
  let prompt = '';
  const brain = createBrainDecider(async p => { prompt = p; return { text: '```json\n{"choice":"repair","why":"tests failed"}\n```', provider: 'sim', model: 'fixture' }; });
  const handlers = { ...defaultProductionInProcessHandlers(), 'ta-decide': createTaDecideHandler({ deciders: { brain } }) };
  const s = await runGraph(DECIDE, { runId: 'brain-green', quiet: true, input: { ask: 'next?', context: { decider: 'brain', options: ['repair', 'wait'] }, prior: { tests: 'failed' } }, deps: { root, inProcessHandlers: handlers } });
  expect(s.path).toEqual(['decision', 'done']);
  expect(out(s).result).toEqual({ decided: true, choice: 'repair', why: 'tests failed' });
  expect(out(s).evidence?.brain).toEqual({ provider: 'sim', model: 'fixture' });
  expect(prompt).toContain('tests');
});

test('brain simulation RED: unavailable or invalid provider fails closed without repair', async () => {
  for (const [id, invoke] of [
    ['offline', async () => { throw new Error('provider offline'); }],
    ['invalid', async () => ({ text: 'not JSON', provider: 'sim', model: 'fixture' })],
    ['offmenu', async () => ({ text: '{"choice":"force","why":"bad"}', provider: 'sim', model: 'fixture' })],
  ] as const) {
    const handlers = { ...defaultProductionInProcessHandlers(), 'ta-decide': createTaDecideHandler({ deciders: { brain: createBrainDecider(invoke) } }) };
    const s = await runGraph(DECIDE, { runId: `brain-red-${id}`, quiet: true, input: { ask: 'next?', context: { decider: 'brain', options: ['repair', 'wait'] } }, deps: { root, inProcessHandlers: handlers } });
    expect(s.status).toBe('failed');
    expect(s.nodes[0]?.error).toBeTruthy();
    expect(s.path).not.toContain('done');
  }
});

test('make: ask-only drafts use the provider and validate its actual source', async () => {
  const maker = createArtifactMaker(async prompt => {
    expect(prompt).toContain('Export a flag');
    return { text: '```ts\nexport const flag = true;\n```', provider: 'sim', model: 'fixture' };
  });
  const result = await maker({ graphId: 'g', runId: 'r', nodeId: 'make', artifactDir: root,
    ask: 'Export a flag', kind: 'code', doneWhen: ['syntax-ok'], params: {}, prior: {} });
  expect(result.checks['syntax-ok']).toBe(true);
  expect(readFileSync(result.ref!, 'utf8')).toBe('export const flag = true;');
});
