// CHILD-HARNESS-RUNS-GRAPH — pure parts: policy parse · argv fill · end parse · judge · node-kind distribution. Literal expectations.
import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  attachUnionMemberReceipt, childHarnessEngineFor, fillGraphRuntimeArgv, judgeGraphRunEnd, nodeKindDistribution, nodeKindLine, parseChildHarnessEngineSettings, parseGraphRunEnd,
  prRefInReply, requireDoneArtifact, readGraphRunFailure,
} from './child-harness-graph.js';

const TERMINALS = { 'pr-opened': 'done', merged: 'done', 'gate-failed': 'failed' } as const;

test('engine settings: a bad engine name, a missing graph block and a path-like goal file are all listed', () => {
  const bad = parseChildHarnessEngineSettings({ engines: { graph: 'graf' }, graph_engine: { graph: '', entrance: 'x', goal_file: '../g.md' } });
  expect(bad.settings).toBeNull();
  expect(bad.errors).toEqual([
    'drivers.child-harness.engines.graph: one of agent | graph is required',
    'drivers.child-harness.graph_engine.graph: a non-empty string is required',
    'drivers.child-harness.graph_engine.goal_file: a bare file name is required',
  ]);
  const ok = parseChildHarnessEngineSettings({ engines: { graph: 'graph' }, graph_engine: { graph: 'g.yaml', entrance: 'e', goal_file: 'goal.md' } });
  expect(ok.settings).toEqual({ engines: { graph: 'graph' }, graph: 'g.yaml', entrance: 'e', goalFile: 'goal.md', doneArtifact: { graph: {}, agent: null, runtime: {} }, deliverableRuntime: {}, handoffExclude: [] });
  expect(childHarnessEngineFor(ok.settings!, 'graph')).toBe('graph');
  expect(childHarnessEngineFor(ok.settings!, 'sh')).toBe('agent');
});

test('graph argv: {goal_file} filled · a {goal} slot is refused (a goal never rides argv) · no slot is refused', () => {
  expect(fillGraphRuntimeArgv(['eln', 'self', 'implement', '--feature-file', '{goal_file}'], '/s/goal.md')).toEqual(['eln', 'self', 'implement', '--feature-file', '/s/goal.md']);
  expect(() => fillGraphRuntimeArgv(['eln', '{goal}'], '/s/goal.md')).toThrow('graph engine runtime: use {goal_file}, not {goal} (a goal is a file, never an argv word)');
  expect(() => fillGraphRuntimeArgv(['eln'], '/s/goal.md')).toThrow('graph engine runtime: the argv has no {goal_file} slot');
});

test('end parse: the LAST JSON line with a stage wins · log lines and non-stage JSON are skipped', () => {
  const out = '[self-implement] start\n{"stage":"gate","ok":false}\n{"note":1}\n{"stage":"pr-opened","ok":true,"runId":"r1","engine":"graph","graphRunId":"si-r1","prUrl":"u","prNumber":7}\ntrailing text\n';
  expect(parseGraphRunEnd(out)).toEqual({ stage: 'pr-opened', ok: true, runId: 'r1', prUrl: 'u', prNumber: 7, branch: null, detail: null, engine: 'graph', graphRunId: 'si-r1' });
  expect(parseGraphRunEnd('Error: boom').stage).toBeNull();
});

test('judge: done terminal → done · failed terminal → blocked · unknown stage → blocked · stop wins', () => {
  const end = (stage: string | null) => ({ stage, ok: true, runId: 'r', prUrl: null, prNumber: null, branch: null, detail: null, engine: 'graph', graphRunId: null });
  expect(judgeGraphRunEnd(end('pr-opened'), 0, TERMINALS, null)).toEqual({ state: 'done', turns: 1, sessionId: 'r', reply: 'graph pr-opened · engine graph · run r', reason: 'terminal pr-opened (done)' });
  expect(judgeGraphRunEnd(end('gate-failed'), 0, TERMINALS, null).reason).toBe('terminal gate-failed (failed)');
  expect(judgeGraphRunEnd(end('error'), 1, TERMINALS, null)).toMatchObject({ state: 'blocked', reason: 'graph runner aborted (failure detail unavailable)' });
  expect(judgeGraphRunEnd(end(null), null, TERMINALS, null).reason).toBe('graph run printed no terminal (exit signal)');
  expect(judgeGraphRunEnd(end('pr-opened'), 0, TERMINALS, 'timeout')).toMatchObject({ state: 'blocked', reason: 'stopped: timeout' });
});

test('node-kind distribution: counts per kind · unknown ids counted · sorted line', () => {
  const kinds = { implement: 'agent', gate: 'gate', review: 'judge', 'open-pr': 'git' };
  const d = nodeKindDistribution(['implement', 'gate', 'review', 'gate', 'open-pr', 'ghost'], kinds);
  expect(d).toEqual({ agent: 1, gate: 2, git: 1, judge: 1, unknown: 1 });
  expect(nodeKindLine(d)).toBe('kinds agent 1 · gate 2 · git 1 · judge 1 · unknown 1');
  expect(nodeKindLine({})).toBe('kinds none');
});

test('PR ref in a reply: last pull URL wins · else last #N (≥2 digits) · none → null', () => {
  expect(prRefInReply('see https://github.com/o/r/pull/12 then https://github.com/o/r/pull/345')).toBe('345');
  expect(prRefInReply('opened #42 and later #4210')).toBe('4210');
  expect(prRefInReply('step #1 done · scene GREEN')).toBeNull();
});

test('done needs its artifact: not done / not required → unchanged · exists → done · unknown → done unverified · absent → blocked', () => {
  const done = { state: 'done' as const, turns: 1, sessionId: null, reply: 'r', reason: 'ok' };
  expect(requireDoneArtifact({ ...done, state: 'blocked' }, 'pr', null, () => true).state).toBe('blocked');
  expect(requireDoneArtifact(done, null, null, () => false)).toEqual(done);
  expect(requireDoneArtifact(done, 'pr', '7', () => true).reason).toBe('ok · PR 7');
  // a document body: the checked envelopes ride the reply the Elan's artifact judge reads; none → blocked
  const env = requireDoneArtifact(done, 'envelope', null, () => true, () => ['mice.requirements']);
  expect([env.state, env.reply.split('\n').at(-1)]).toEqual(['done', 'checked: elan-artifact@1 envelope(s) mice.requirements']);
  expect(requireDoneArtifact(done, 'envelope', null, () => true, () => []).state).toBe('blocked');
  expect(requireDoneArtifact(done, 'pr', '7', () => null).reason).toBe('ok · PR 7 unverified');
  expect(requireDoneArtifact(done, 'pr', '7', () => false)).toMatchObject({ state: 'blocked', reason: 'done without artifact: PR 7 not found (ok)' });
  expect(requireDoneArtifact(done, 'pr', null, () => true)).toMatchObject({ state: 'blocked', reason: 'done without artifact: no PR named (ok)' });
});

test('attachUnionMemberReceipt preserves member-to-receipt association and syncs blocked artifact status', () => {
  const done = { state: 'done' as const, turns: 1, sessionId: 's1', reply: 'ok', reason: 'terminal pr-opened (done)' };
  const member = { captain: 'captain', lease: 'lease-1', unit: 'slice-1', verb: 'make', ladderLevel: 3 };
  expect(attachUnionMemberReceipt(done, undefined, { receipt: 'si-1', kind: 'graph' })).toEqual(done);
  const withGraph = attachUnionMemberReceipt(done, member, { receipt: ' si-1 ', kind: 'graph' });
  expect(withGraph.member).toEqual(member);
  expect(withGraph.memberReceipt).toEqual({ member, receipt: 'si-1', kind: 'graph', status: 'done' });
  const emptyReceipt = attachUnionMemberReceipt(done, member, { receipt: '   ' });
  expect(emptyReceipt.memberReceipt).toEqual({ member, receipt: null, kind: 'none', status: 'done' });
  const blocked = requireDoneArtifact(withGraph, 'pr', null, () => true);
  expect(blocked.state).toBe('blocked');
  expect(blocked.memberReceipt).toEqual({ member, receipt: 'si-1', kind: 'graph', status: 'blocked' });
});

test('ledger retains redacted multiline no-diff explanation and never invents one', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-failure-'));
  try {
    const dir = join(root, 'graph-runs', 'pipeline');
    mkdirSync(dir, { recursive: true });
    const read = (error: string) => {
      writeFileSync(join(dir, 'run.json'), JSON.stringify({ nodes: [{ nodeId: 'implement', ok: false, error }] }));
      return readGraphRunFailure(root, 'pipeline', 'run', { implement: 'agent' });
    };
    const token = 'sk-abcdefghijklmnopqrstuvwxyz1234567890';
    const result = read(`implement-abort=no-diff · aborted: [상한 2000자 — 앞부분 20자 생략]\ntool output ${token}\nThe body found an incompatible interface.`);
    expect(result).toContain('The body found an incompatible interface.');
    expect(result).not.toContain(token);
    expect(read('implement-abort=no-diff · aborted: no changes')).toBe('failed node implement (agent): implement-abort=no-diff · aborted: no changes');
    // source: graphs/policies/fleet-conductor.yaml autopsy.no_change_answer_max_chars
    expect(read(`implement-abort=no-diff · aborted: ${'x'.repeat(5000)}`)!.length).toBeLessThanOrEqual('failed node implement (agent): '.length + 4000);
    expect(read('')).toBe('failed node implement (agent): no error recorded');
    expect(read('other failure\nsecond line')).toBe('failed node implement (agent): other failure');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
