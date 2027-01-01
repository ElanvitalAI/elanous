import assert from 'node:assert/strict';
import { stringify } from 'yaml';
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import { runPattern } from '../../../kit/union-spec/run.js';
import type { SimWorldScenario } from '../types.js';
import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';

function makeSpec(maxHandoffs = 3, withBilling = false) {
  const spec = parseUnionSpec(stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'complaint' }, spec: { goal: 'resolve complaint', bodies: { desk: { needs: { verbs: ['research'] } }, engineer: { needs: { verbs: ['make'] } }, ...(withBilling ? { billing: { needs: { verbs: ['execute'] } } } : {}) }, topology: { pattern: 'handoff', agents: [{ name: 'desk', body: 'desk', scope: 'triage' }, { name: 'engineer', body: 'engineer', scope: 'repair' }, ...(withBilling ? [{ name: 'billing', body: 'billing', scope: 'refund' }] : [])], first: 'desk', maxHandoffs }, failure: { retry: 0 } } }));
  assert.ok(!Array.isArray(spec), `invalid scene spec: ${JSON.stringify(spec)}`); return spec;
}
const base = { now: () => 1, record() {} };
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'SIX-WAYS-A-HANDOVER-KEEPS-WHAT-IS-DONE', title: 'A handover keeps work when nobody fits', async run(ctx) {
  let calls = 0;
  const route: { body: string | undefined; goal: string; scope: string; open: string; others: string[] }[] = [];
  const stopped = await runPattern(makeSpec(), { ...base, async launch({ needs, task }) { const prompt = JSON.parse(task.prompt); route.push({ body: needs.verbs?.[0], goal: prompt.goal, scope: prompt.scope, open: prompt.open, others: prompt.others.map((agent: { name: string }) => agent.name) }); return { ok: true, output: JSON.stringify(++calls === 1 ? { done: 'logged complaint', open: 'repair', to: 'engineer', refusal: 'needs repair' } : { done: 'repaired valve', open: 'refund', to: 'billing', refusal: 'needs billing' }) }; } });
  assert.deepEqual({ route, recipient: stopped.detail?.history?.at(-1)?.to, status: stopped.detail?.status }, { route: [{ body: 'research', goal: 'resolve complaint', scope: 'triage', open: 'resolve complaint', others: ['engineer'] }, { body: 'make', goal: 'resolve complaint', scope: 'repair', open: 'repair', others: ['desk'] }], recipient: 'billing', status: 'nobody fits' }, `U1 expected desk → engineer → unavailable billing; observed ${JSON.stringify({ route, recipient: stopped.detail?.history?.at(-1)?.to, status: stopped.detail?.status })}`);
  assert.equal(stopped.endReason, 'failed', `Expected failed handover; observed ${JSON.stringify(stopped)}`);
  assert.equal(stopped.detail?.status, 'nobody fits', `Expected nobody fits; observed ${JSON.stringify(stopped.detail)}`);
  assert.deepEqual(stopped.detail?.history, [{ agent: 'desk', done: 'logged complaint', open: 'repair', to: 'engineer' }, { agent: 'engineer', done: 'repaired valve', open: 'refund', to: 'billing' }], `C1 expected both agents and recipients; observed ${JSON.stringify(stopped.detail?.history)}`);
  assert.equal(stopped.detail?.open, 'refund', `Expected refund open; observed ${JSON.stringify(stopped.detail)}`);
  assert.equal(calls, 2, `Expected two calls; observed ${calls}`);
  calls = 0;
  const retried = await runPattern(makeSpec(), { ...base, async launch({ task }) { calls++; const prompt = JSON.parse(task.prompt); if (calls === 2) assert.equal(prompt.noVerdict, 'I logged the complaint.', `Expected prior unreadable reply; observed ${JSON.stringify(prompt)}`); if (calls === 3) assert.equal(prompt.scope, 'repair', `Expected repair scope; observed ${JSON.stringify(prompt)}`); return { ok: true, output: calls === 1 ? 'I logged the complaint.' : JSON.stringify(calls === 2 ? { done: 'logged complaint', open: 'repair', to: 'engineer', refusal: 'needs repair' } : { done: 'repaired valve', open: '', result: 'resolved' }) }; } });
  assert.equal(calls, 3, `C2 expected 3 calls; observed ${calls}`);
  assert.equal(retried.detail?.status, 'done', `Expected retry to finish; observed ${JSON.stringify(retried.detail)}`);
  calls = 0;
  const limit = await runPattern(makeSpec(1), { ...base, async launch() { return { ok: true, output: JSON.stringify(++calls === 1 ? { done: 'logged complaint', open: 'repair', to: 'engineer', refusal: 'needs repair' } : { done: 'repaired valve', open: 'refund', to: 'billing', refusal: 'needs billing' }) }; } });
  assert.equal(limit.detail?.open, 'refund', `Expected refund open at limit; observed ${JSON.stringify(limit.detail)}`);
  assert.equal(limit.detail?.history?.at(-1)?.agent, 'engineer', `Expected engineer last at limit; observed ${JSON.stringify(limit.detail)}`);
  // The next recipient exists and has not refused: only the move limit separates these runs.
  async function withLimit(max: number) {
    const scopes: string[] = [];
    const result = await runPattern(makeSpec(max, true), { ...base, async launch({ task }) {
      const prompt = JSON.parse(task.prompt); scopes.push(prompt.scope);
      return { ok: true, output: JSON.stringify(prompt.scope === 'triage' ? { done: 'logged complaint', open: 'repair', to: 'engineer', refusal: 'needs repair' } : prompt.scope === 'repair' ? { done: 'repaired valve', open: 'refund', to: 'billing', refusal: 'needs billing' } : { done: 'issued refund', open: '', result: 'resolved' }) };
    } });
    return { result, scopes };
  }
  const bounded = await withLimit(1), unbounded = await withLimit(3);
  const limitEvidence = { status: bounded.result.detail?.status, endReason: bounded.result.endReason, open: bounded.result.detail?.open, last: bounded.result.detail?.history?.at(-1)?.agent, next: bounded.result.detail?.history?.at(-1)?.to, boundedScopes: bounded.scopes, controlStatus: unbounded.result.detail?.status, controlEndReason: unbounded.result.endReason, controlScopes: unbounded.scopes };
  assert.deepEqual(limitEvidence, { status: 'nobody fits', endReason: 'failed', open: 'refund', last: 'engineer', next: 'billing', boundedScopes: ['triage', 'repair'], controlStatus: 'done', controlEndReason: 'done', controlScopes: ['triage', 'repair', 'refund'] }, `E1 expected bounded stop before available billing and unbounded completion; observed ${JSON.stringify(limitEvidence)}`);
  let state: import('../../../kit/union-spec/run.js').HandoffState | null = null;
  const handoffState = { async read() { return state; }, async write(value: import('../../../kit/union-spec/run.js').HandoffState) { state = value; } };
  calls = 0;
  const interrupted = await runPattern(makeSpec(), { ...base, handoffState, async launch() { if (++calls === 1) return { ok: true, output: JSON.stringify({ done: 'logged complaint', open: 'repair', to: 'engineer', refusal: 'needs repair' }) }; return { ok: false, output: '' }; } });
  assert.equal(interrupted.detail?.status, 'not checked', `Expected not checked; observed ${JSON.stringify(interrupted.detail)}`);
  assert.equal(interrupted.detail?.history?.[0]?.done, 'logged complaint', `Expected preserved complaint; observed ${JSON.stringify(interrupted.detail)}`);
  const resumed = await runPattern(makeSpec(), { ...base, handoffState, async launch() { return { ok: true, output: JSON.stringify({ done: 'repaired valve', open: 'refund', to: 'billing', refusal: 'needs billing' }) }; } });
  assert.equal(resumed.detail?.history?.length, 2, `Expected two resumed steps; observed ${JSON.stringify(resumed.detail)}`);
  calls = 0;
  const malformed = await runPattern(makeSpec(), { ...base, async launch() { calls++; return { ok: true, output: JSON.stringify({ done: 'claimed', open: 'still open', result: 'incorrectly finished' }) }; } });
  assert.equal(calls, 2, `Expected two calls; observed ${calls}`);
  assert.equal(malformed.endReason, 'failed', `Expected malformed reply to fail; observed ${JSON.stringify(malformed)}`);
  assert.equal(malformed.detail?.open, 'resolve complaint', `Expected original goal open; observed ${JSON.stringify(malformed.detail)}`);
  // Exercise the shipped chat entry as well as the lower-level state checks above.
  const oldRoot = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
  try {
    for (const mode of ['missing', 'retry', 'limit', 'unreadable'] as const) {
      const document = JSON.stringify(makeSpec(mode === 'limit' ? 1 : 3, mode === 'limit'));
      const prompts: any[] = [];
      const result = await dispatchWorkTogether({ document, why: 'person-chose' }, { surface: 'chat', agentCwd: ctx.universeRoot }, { async launch({ task }) {
        const prompt = JSON.parse(task.prompt); prompts.push(prompt);
        let output: string;
        if (mode === 'retry' && prompts.length === 1) output = 'I logged the complaint.';
        else if (mode === 'unreadable' && prompt.scope === 'repair') output = 'not in the requested form';
        else output = JSON.stringify(prompt.scope === 'triage' ? { done: 'logged complaint', open: 'repair', to: 'engineer', refusal: 'needs repair' } : mode === 'retry' ? { done: 'repaired valve', open: '', result: 'resolved' } : { done: 'repaired valve', open: 'refund', to: 'billing', refusal: 'needs billing' });
        return { ok: true, output };
      } });
      const observed = JSON.stringify({ result, prompts });
      assert.ok('record' in result && result.record && result.final, `Expected ${mode} to return a record and visible answer; observed ${observed}`);
      if (!('record' in result) || !result.record || !result.final) continue;
      if (mode === 'retry') {
        assert.ok(result.ok && result.record.endReason === 'done' && prompts.length === 3 && prompts[1]?.noVerdict === 'I logged the complaint.' && prompts[2]?.scope === 'repair', `C2 expected one retry followed by engineer and completion; observed ${observed}`);
      } else {
        const expectedOpen = mode === 'unreadable' ? 'repair' : 'refund';
        assert.ok(!result.ok && result.record.endReason === 'failed' && result.final.answer.includes('desk: logged complaint') && result.final.open.some(s => s.includes(expectedOpen) && s.includes(mode === 'unreadable' ? 'engineer' : 'billing')), `C1 E1 expected unfinished attributed work and ${expectedOpen} with recipient; observed ${observed}`);
        if (mode !== 'unreadable') assert.ok(result.final.answer.includes('engineer: repaired valve'), `C1 expected engineer's finished repair; observed ${observed}`);
        if (mode === 'limit') assert.ok(result.record.detail?.history?.at(-1)?.agent === 'engineer' && prompts.length === 2, `E1 expected engineer last and available billing not launched; observed ${observed}`);
        if (mode === 'unreadable') assert.ok(prompts.length === 3 && prompts[2]?.noVerdict === 'not in the requested form', `C2 expected one retry of unreadable engineer reply; observed ${observed}`);
      }
    }
  } finally { if (oldRoot === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldRoot; }
  ctx.recorder.event('handover', { seed: ctx.seed }); return { ok: true };
} }];
