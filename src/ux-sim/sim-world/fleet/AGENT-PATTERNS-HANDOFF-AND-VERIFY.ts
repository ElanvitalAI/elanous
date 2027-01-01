import assert from 'node:assert/strict';
import { stringify } from 'yaml';
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import { runPattern, type PatternPorts } from '../../../kit/union-spec/run.js';
import type { SimWorldScenario } from '../types.js';

function spec(topology: unknown) {
  const parsed = parseUnionSpec(stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'scene' }, spec: { goal: 'deliver', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } }, topology, failure: { retry: 0 } } }));
  assert.ok(!Array.isArray(parsed)); return parsed;
}
const handoff = spec({ pattern: 'handoff', agents: [{ name: 'a', body: 'maker', scope: 'triage' }, { name: 'b', body: 'checker', scope: 'work' }], first: 'a', maxHandoffs: 3 });
const verify = spec({ pattern: 'generator-verifier', make: { body: 'maker' }, verify: { body: 'checker', checks: ['tests'] }, maxRounds: 4 });
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'AGENT-PATTERNS-HANDOFF-AND-VERIFY', title: 'Bounded handoff and verification', async run(ctx) {
  const base = { now: () => 1, record() {} };
  let calls = 0;
  const moved = await runPattern(handoff, { ...base, async launch({ task }) { calls++; if (calls === 1) return { ok: true, output: JSON.stringify({ done: 'triaged', open: 'repair', to: 'b', refusal: 'outside scope' }) }; const prompt = JSON.parse(task.prompt); assert.equal(prompt.goal, 'deliver'); assert.equal(prompt.open, 'repair'); return { ok: true, output: JSON.stringify({ done: 'repaired', open: '', result: 'fixed' }) }; } });
  assert.equal(moved.detail?.status, 'done');
  let saved: import('../../../kit/union-spec/run.js').HandoffState | null = null;
  const state = { async read() { return saved; }, async write(s: import('../../../kit/union-spec/run.js').HandoffState) { saved = s; } };
  calls = 0;
  await runPattern(handoff, { ...base, handoffState: state, async launch() { if (++calls === 1) return { ok: true, output: JSON.stringify({ done: 'triaged', open: 'repair', to: 'b', refusal: 'outside scope' }) }; throw Error('disappeared'); } });
  const resumed = await runPattern(handoff, { ...base, handoffState: state, async launch({ task }) { const prompt = JSON.parse(task.prompt); assert.equal(prompt.done, 'triaged'); assert.equal(prompt.open, 'repair'); return { ok: true, output: JSON.stringify({ done: 'fixed', open: '', result: 'ok' }) }; } });
  assert.equal(resumed.detail?.status, 'done');
  calls = 0;
  const loop = await runPattern(handoff, { ...base, async launch() { calls++; return { ok: true, output: JSON.stringify({ done: '', open: 'repair', to: calls === 1 ? 'b' : 'a', refusal: `no ${calls}` }) }; } });
  assert.equal(loop.detail?.status, 'circle'); assert.equal(calls, 3); assert.deepEqual(loop.detail?.refusals, [{ agent: 'a', reason: 'no 1' }, { agent: 'b', reason: 'no 2' }, { agent: 'a', reason: 'no 3' }]);
  calls = 0; const ids: string[] = [];
  const ports: PatternPorts = { ...base, async check(_check, result) { return result === 'bad' ? { status: 'failed', evidence: 'exit 1' } : { status: 'passed', evidence: 'exit 0' }; }, async launch({ task }) { ids.push(task.taskId); calls++; if (calls === 1) return { ok: true, output: 'bad' }; if (calls === 2) { assert.equal(JSON.parse(task.prompt).failedChecks[0].evidence, 'exit 1'); return { ok: true, output: 'good' }; } return { ok: true, output: '{"pass":true}' }; } };
  const fixed = await runPattern(verify, ports); assert.equal(fixed.detail?.status, 'done'); assert.equal(new Set(ids).size, 3);
  calls = 0; const stuck = await runPattern(verify, { ...ports, async launch() { calls++; return { ok: true, output: 'bad' }; } }); assert.equal(stuck.detail?.status, 'unchanged failure'); assert.equal(calls, 2);
  const dead = await runPattern(verify, { ...ports, async launch({ task }) { return task.taskId === 'pattern-1' ? { ok: true, output: 'good' } : { ok: false, output: '' }; } }); assert.equal(dead.detail?.status, 'not checked');
  // The verifier knows the goal. What the goal still lacks goes back to the maker, although every measured check holds.
  const asked: Record<string, unknown>[] = []; const verdicts = ['{"pass":false,"check":"goal","evidence":"the third case is missing"}', 'I think it is fine.', '{"pass":true}'];
  const gap = await runPattern(verify, { ...ports, async check() { return { status: 'passed', evidence: 'exit 0' }; }, async launch({ task }) { const p = JSON.parse(task.prompt); asked.push(p); return { ok: true, output: p.role ? verdicts.shift()! : `result ${asked.length}` }; } });
  assert.equal(gap.detail?.status, 'done'); assert.equal(gap.detail?.result, 'result 3'); assert.equal(asked[1]!.goal, 'deliver'); assert.deepEqual(asked[2]!.failedChecks, [{ check: 'goal', evidence: 'the third case is missing' }]);
  // Words instead of a verdict are asked for once more, and never read as a yes.
  assert.equal(asked[4]!.noVerdict, 'I think it is fine.'); assert.equal(asked.length, 5);
  let words = 0; const mute = await runPattern(verify, { ...ports, async check() { return { status: 'passed', evidence: 'exit 0' }; }, async launch({ task }) { const p = JSON.parse(task.prompt); if (p.role) words++; return { ok: true, output: 'Looks good to me' }; } });
  assert.equal(mute.detail?.status, 'not checked'); assert.equal(words, 2); assert.equal(mute.detail?.openChecks?.[0]?.evidence, 'the verifier gave no verdict');
  const limitSpec = spec({ pattern: 'generator-verifier', make: { body: 'maker' }, verify: { body: 'checker', checks: ['tests'] }, maxRounds: 1 });
  const limit = await runPattern(limitSpec, { ...ports, async launch() { return { ok: true, output: 'bad' }; } }); assert.equal(limit.detail?.status, 'round limit'); assert.equal(limit.detail?.openChecks?.[0]?.check, 'tests');
  ctx.recorder.event('patterns', { seed: ctx.seed }); return { ok: true };
} }];
