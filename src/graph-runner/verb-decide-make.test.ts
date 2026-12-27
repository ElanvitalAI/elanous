// ELAN-V5 S9.c · S9.d — production handler:ta-decide / handler:ta-make: graphs/units/verbs/{decide,make}.yaml run through runGraph
// with the production registry (no custom inProcessHandlers) · providers fail closed · literals only (rule 11).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultProductionInProcessHandlers } from './in-process-registry.js';
import { runGraph } from './runner.js';
import { createArtifactMaker, createBrainDecider, createTaDecideHandler, createTaMakeHandler } from './ta-decide-make-handlers.js';
import { decideQuestions, sensitiveQuestion } from '../kit/grid/vote.js';

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'verb-decide-make-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });
const DECIDE = join(process.cwd(), 'graphs/units/verbs/decide.yaml');
const MAKE = join(process.cwd(), 'graphs/units/verbs/make.yaml');
const out = (s: { nodes: { output?: unknown }[] }) => JSON.parse(String(s.nodes[0]?.output ?? '{}')) as { outcome: string; result?: Record<string, unknown>; evidence?: Record<string, unknown> };

test('votes isolate failed and malformed brains from later questions', async () => {
  let attempt = 0;
  const result = await decideQuestions([
    { id: 'first', ask: 'Which format?', options: ['a', 'b'] },
    { id: 'second', ask: 'Which layout?', options: ['a', 'b'] },
  ], async () => {
    const n = attempt++;
    if (n === 0) throw new Error('offline');
    if (n === 1) return { asked: 'claude', end: { state: 'done', summary: '', reply: 'broken', answeredBy: [{ provider: 'claude', model: 'fake' }] } };
    const maker = n === 2 || n === 3 ? 'claude' : n === 4 ? 'codex' : 'grok';
    return { asked: maker, end: { state: 'done', summary: '', reply: '{"choice":"a","why":"clear"}', answeredBy: [{ provider: maker, model: 'fake' }] } };
  });
  expect(result[0]?.votes).toEqual([{ maker: 'claude', choice: 'a', why: 'clear' }]);
  expect(result[0]?.choice).toBeNull();
  expect(result[1]?.votes).toEqual([{ maker: 'claude', choice: 'a', why: 'clear' }, { maker: 'codex', choice: 'a', why: 'clear' }, { maker: 'grok', choice: 'a', why: 'clear' }]);
  expect(result[1]?.choice).toBe('a');
});

test('a brain with an unknown maker does not cast a vote', async () => {
  const makers = ['unknown', 'claude', 'codex'];
  const result = await decideQuestions([{ id: 'q', ask: 'Which format?', options: ['a', 'b'] }], async () => {
    const maker = makers.shift()!;
    return { asked: maker, end: { state: 'done', summary: '', reply: '{"choice":"a","why":"clear"}', answeredBy: [{ provider: maker, model: 'fake' }] } };
  });
  expect(result[0]?.votes).toEqual([{ maker: 'claude', choice: 'a', why: 'clear' }, { maker: 'codex', choice: 'a', why: 'clear' }]);
});

test('maker names differing only in case are one vote', async () => {
  const makers = ['claude', 'ACP:CLAUDE', 'codex'];
  const result = await decideQuestions([{ id: 'q', ask: 'Which format?', options: ['a', 'b'] }], async () => {
    const maker = makers.shift()!;
    return { asked: maker, end: { state: 'done', summary: '', reply: '{"choice":"a","why":"clear"}', answeredBy: [{ provider: maker, model: 'fake' }] } };
  });
  expect(result[0]?.votes).toEqual([{ maker: 'claude', choice: 'a', why: 'clear' }, { maker: 'codex', choice: 'a', why: 'clear' }]);
});

test('sensitive question detects inflected English terms', () => {
  for (const ask of ['Deleting records?', 'Customers affected?', 'Making payments?', 'Removing a file?', 'Pricing changes?']) expect(sensitiveQuestion(ask)).toBe(true);
  expect(sensitiveQuestion('Which layout?')).toBe(false);
});

test('decide: explicit approval applies to every question', async () => {
  const makers = ['claude', 'codex', 'grok'];
  const h = createTaDecideHandler({ voteTurn: async () => {
    const maker = makers.shift()!;
    return { asked: maker, end: { state: 'done', summary: '', reply: '{"choice":"yes","why":"clear"}', answeredBy: [{ provider: maker, model: 'fake' }] } };
  } });
  const result = await h({ graphId: 'g', runId: 'r', nodeId: 'n', outputs: {}, input: { context: { requiresApproval: true, approvedBy: 'someone', questions: [{ id: 'q', ask: 'Proceed?', options: ['yes', 'no'] }] } } });
  expect(result.outcome).toBe('needs-human');
  expect(result.result).toMatchObject({ decided: false });
});

test('decide: malformed approval metadata fails closed before voting', async () => {
  const h = createTaDecideHandler({ voteTurn: async () => { throw new Error('must not ask a brain'); } });
  const result = await h({ graphId: 'g', runId: 'r', nodeId: 'n', outputs: {}, input: { context: { requiresApproval: 'true', questions: [{ id: 'q', ask: 'Proceed?', options: ['yes', 'no'] }] } } });
  expect(result.outcome).toBe('failed');
  expect(result.evidence?.error).toBe('invalid-approval');
});

test('decide: malformed approval metadata fails closed on a single question', async () => {
  const h = createTaDecideHandler();
  const result = await h({ graphId: 'g', runId: 'r', nodeId: 'n', outputs: {}, input: { ask: 'Proceed?', context: { requiresApproval: 'true', options: ['yes', 'no'] } } });
  expect(result.outcome).toBe('failed');
  expect(result.evidence?.error).toBe('invalid-approval');
});

test('decide: malformed sensitive metadata fails closed', async () => {
  const h = createTaDecideHandler({ voteTurn: async () => { throw new Error('must not ask a brain'); } });
  const result = await h({ graphId: 'g', runId: 'r', nodeId: 'n', outputs: {}, input: { context: { questions: [{ id: 'q', ask: 'Proceed?', options: ['yes', 'no'], sensitive: 'true' }] } } });
  expect(result.outcome).toBe('failed');
  expect(result.evidence?.error).toBe('invalid-questions');
});

test('decide: a choice without a reason is not a decision', async () => {
  const h = createTaDecideHandler({ deciders: { silent: () => ({ choice: 'repair', why: '  ' }) } });
  const result = await h({ graphId: 'g', runId: 'r', nodeId: 'n', outputs: {}, input: { ask: 'which', context: { options: ['repair'], decider: 'silent' } } });
  expect(result.outcome).toBe('failed');
  expect(result.evidence?.error).toBe('missing-reason');
});

test('decide: explicit sensitive questions require a person even when a name is supplied', async () => {
  for (const [i, ask] of ['Spend money?', 'Change security?', 'Delete the file?', 'Contact the customer?'].entries()) {
    const s = await runGraph(DECIDE, { runId: `sensitive-${i}`, quiet: true, input: { ask, context: { options: ['yes', 'no'], approvedBy: 'someone' } }, deps: { root } });
    expect(s.path).toEqual(['decision', 'needs-human']);
    expect(out(s).result).toEqual({ decided: false, proposed: 'yes', why: 'unconditional option' });
  }
});

test('decide: multiple questions record distinct maker votes and leave ties, sensitive questions and silence open', async () => {
  const seen: string[] = [];
  const answers: Record<string, Array<{ maker: string; choice: string; why: string } | null>> = {
    repair: [{ maker: 'claude', choice: 'repair', why: 'safer' }, { maker: 'codex', choice: 'wait', why: 'risk' }, { maker: 'grok', choice: 'repair', why: 'restores service' }],
    style: [{ maker: 'claude', choice: 'light', why: 'clear' }, { maker: 'codex', choice: 'dark', why: 'readable' }, null],
    money: [{ maker: 'claude', choice: 'yes', why: 'needed' }, { maker: 'codex', choice: 'yes', why: 'worth it' }, null],
    silent: [null, null, null],
  };
  const handler = createTaDecideHandler({ voteTurn: async (q, excluded) => {
    seen.push(q.id);
    const a = answers[q.id]!.shift();
    if (!a) return { end: null, asked: null };
    expect(excluded).not.toContain(a.maker);
    return { asked: a.maker, end: { state: 'done', summary: '', reply: JSON.stringify({ choice: a.choice, why: a.why }), answeredBy: [{ provider: a.maker, model: 'fake' }] } };
  } });
  const s = await runGraph(DECIDE, { runId: 'many-questions', quiet: true, input: { context: { questions: [
    { id: 'repair', ask: 'Which repair?', options: ['repair', 'wait'] },
    { id: 'style', ask: 'Which style?', options: ['light', 'dark'] },
    { id: 'money', ask: 'Spend money?', options: ['yes', 'no'] },
    { id: 'silent', ask: 'Which format?', options: ['a', 'b'] },
  ] } }, deps: { root, inProcessHandlers: { ...defaultProductionInProcessHandlers(), 'ta-decide': handler } } });
  expect(s.path).toEqual(['decision', 'needs-human']);
  expect(out(s).result?.questions).toEqual([
    { id: 'repair', ask: 'Which repair?', choice: 'repair', votes: [{ maker: 'claude', choice: 'repair', why: 'safer' }, { maker: 'codex', choice: 'wait', why: 'risk' }, { maker: 'grok', choice: 'repair', why: 'restores service' }], disagreement: true, needsHuman: false, reason: null },
    { id: 'style', ask: 'Which style?', choice: null, votes: [{ maker: 'claude', choice: 'light', why: 'clear' }, { maker: 'codex', choice: 'dark', why: 'readable' }], disagreement: true, needsHuman: true, reason: 'tie' },
    { id: 'money', ask: 'Spend money?', choice: null, votes: [{ maker: 'claude', choice: 'yes', why: 'needed' }, { maker: 'codex', choice: 'yes', why: 'worth it' }], disagreement: false, needsHuman: true, reason: 'sensitive question' },
    { id: 'silent', ask: 'Which format?', choice: null, votes: [], disagreement: false, needsHuman: true, reason: 'not enough distinct makers answered' },
  ]);
  expect(seen).toEqual(['repair', 'repair', 'repair', 'style', 'style', 'style', 'money', 'money', 'money', 'silent', 'silent', 'silent']);
});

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
