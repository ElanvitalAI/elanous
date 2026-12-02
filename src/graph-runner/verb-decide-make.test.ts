// ELAN-V5 S9.c · S9.d — production handler:ta-decide / handler:ta-make: graphs/units/verbs/{decide,make}.yaml run through runGraph
// with the production registry (no custom inProcessHandlers) · providers fail closed · literals only (rule 11).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultProductionInProcessHandlers } from './in-process-registry.js';
import { runGraph } from './runner.js';
import { createTaDecideHandler, createTaMakeHandler } from './ta-decide-make-handlers.js';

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

test('make: production default has no maker → failed (fail-closed) · done-when is required', async () => {
  const a = await runGraph(MAKE, { runId: 'm1', quiet: true, input: { ask: 'a release note', context: { kind: 'doc', doneWhen: ['has-title'] }, prior: {} }, deps: { root } });
  expect([a.status, a.nodes[0]?.error]).toEqual(['failed', 'ta-make has no maker for kind doc']);
  const b = await runGraph(MAKE, { runId: 'm2', quiet: true, input: { ask: 'a release note', context: { kind: 'doc' }, prior: {} }, deps: { root } });
  expect(b.nodes[0]?.error).toBe('ta-make requires context.doneWhen — a made thing without its check is never done');
});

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
