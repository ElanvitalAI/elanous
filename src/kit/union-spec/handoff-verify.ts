import { jsonAnswer } from './json-answer.js';
import { memberName } from './member-name.js';
import { roundTrip } from './round-trip.js';
import type { UnionSpec } from './types.js';
import type { PatternPorts, PatternRecord } from './run.js';
import { redactSecretText } from '../../debug/secret-redaction.js';

type Handoff = Extract<UnionSpec['spec']['topology'], { pattern: 'handoff' }>;
type Verify = Extract<UnionSpec['spec']['topology'], { pattern: 'generator-verifier' }>;
type Finding = { check: string; evidence: string };
/** The check that is always the verifier's own. */
const GOAL = 'goal', NO_VERDICT = 1000;   // not-policy: so much of an answer without a verdict is shown back to who wrote it

/** Each launch is a new child conversation. Outputs use the JSON protocol described in UNION-SPEC. */
export async function runHandoffVerify(spec: UnionSpec, ports: PatternPorts, attempts: PatternRecord['attempts']): Promise<NonNullable<PatternRecord['detail']>> {
  const t = spec.spec.topology as Handoff | Verify;
  let serial = 0;
  async function launch(pool: string, prompt: string, name: string) {
    const taskId = `pattern-${++serial}`;
    const row: PatternRecord['attempts'][number] = { who: `pool-${Object.keys(spec.spec.bodies).indexOf(pool) + 1}`, task: taskId, name: memberName(spec, pool, name), result: 'failed', sentBack: null };
    attempts.push(row);
    try {
      if (ports.signal?.aborted) { row.result = 'cancelled'; return null; }
      let onAbort: (() => void) | undefined;
      try {
        const cancelled = new Promise<null>(resolve => {
          onAbort = () => resolve(null);
          ports.signal?.addEventListener('abort', onAbort, { once: true });
        });
        const r = await Promise.race([ports.launch({ ...spec.spec.bodies[pool]!, task: { taskId, description: 'Pattern step', prompt, subagentType: 'general-purpose', depth: 0 } }, ports.signal, undefined, name, t.pattern === 'handoff' ? t.agents.find(agent => agent.name === name)?.scope : name), cancelled]);
        row.result = !r || ports.signal?.aborted ? 'cancelled' : r.ok ? 'ok' : 'failed';
        if (r?.ran) row.ran = r.ran;
        if (r?.ok && r.maker && !ports.signal?.aborted) row.maker = r.maker;
        if (r?.provider) row.provider = r.provider;
        if (r?.used !== undefined) row.tools = r.used;
        if (r?.given === 0) row.sentBack = 'The member had no tools';
        if (r?.output && !ports.signal?.aborted) row.words = redactSecretText(r.output);
        if (r && !ports.signal?.aborted) await ports.progress?.({ pattern: t.pattern, attempts, endReason: 'failed' });
        return r?.ok && !ports.signal?.aborted ? r.output : null;
      } finally {
        if (onAbort) ports.signal?.removeEventListener('abort', onAbort);
      }
    } catch { if (ports.signal?.aborted) row.result = 'cancelled'; return null; }
  }
  function json(s: string | null): any { try { return s === null ? null : jsonAnswer(s); } catch { return null; } }
  if (t.pattern === 'handoff') {
    // Keep prior work even when a member reports only its own contribution.
    const keep = (prior: string, next: string): string => {
      if (!prior || next.includes(prior)) return next;
      if (!next || prior.includes(next)) return prior;
      return `${prior}\n${next}`;
    };
    const saved = await ports.handoffState?.read();
    if (saved && (saved.goal !== spec.spec.goal || !t.agents.some(a => a.name === saved.active) || !Number.isSafeInteger(saved.moves) || saved.moves < 0 || saved.moves > t.maxHandoffs)) throw new Error('Invalid handoff state');
    let active = saved?.active ?? t.first, done = saved?.done ?? '', open = saved?.open ?? spec.spec.goal, moves = saved?.moves ?? 0;
    const refusals: { agent: string; reason: string }[] = saved?.refusals.slice() ?? [];
    const history = saved?.history?.map(step => 'agent' in step ? step : { agent: step.from, done: '', open: step.open, to: step.to }) ?? [];
    const finish = (status: 'done' | 'nobody fits' | 'not checked' | 'circle', result = done, openChecks = open.trim() ? [{ check: 'open', evidence: open }] : []) => ({ status, done, open, active, history: history.slice(), refusals: refusals.slice(), openChecks, result });
    const valid = (reply: any) => reply && typeof reply.done === 'string' && typeof reply.open === 'string' && (typeof reply.result === 'string' || (reply.open.trim() !== '' && typeof reply.to === 'string' && typeof reply.refusal === 'string'));
    while (!ports.signal?.aborted) {
      const agent = t.agents.find(a => a.name === active);
      if (!agent) return finish('nobody fits');
      const ask = { goal: spec.spec.goal, done, open, scope: agent.scope,
        others: t.agents.filter(a => a.name !== active).map(a => ({ name: a.name, scope: a.scope })),
        protocol: 'Do the part of the goal that is in your scope. When something of the goal is left for the scope of one of `others`, answer JSON {done,open,to,refusal}: to = its name, refusal = why it is not yours. Answer JSON {done,open,result} only when nothing of the goal is open; result = the whole answer' } as const;
      let said = await launch(agent.body, JSON.stringify(ask), agent.name), reply = json(said);
      if (said !== null && !valid(reply) && !ports.signal?.aborted) { said = await launch(agent.body, JSON.stringify({ ...ask, noVerdict: said.slice(0, NO_VERDICT) }), agent.name); reply = json(said); }
      if (!valid(reply)) return finish('not checked');
      const previousDone = done;
      done = keep(done, reply.done); open = reply.open;
      const move = { from: active, to: reply.to, open };
      const decision = open.trim() && typeof reply.to === 'string' ? roundTrip(history.filter(step => step.to !== undefined).map(step => ({ from: step.agent, to: step.to!, open: step.open })), move, moves, t.maxHandoffs) : 'go';
      history.push({ agent: active, done: reply.done, open, ...(typeof reply.to === 'string' ? { to: reply.to } : {}) });
      if (!open.trim() || typeof reply.result === 'string') return finish('done', typeof reply.result === 'string' ? reply.result : done);
      if (done === previousDone && reply.refusal.trim()) refusals.push({ agent: active, reason: reply.refusal });
      if (decision === 'circle') return finish('circle');
      if (decision === 'limit') return finish('nobody fits');
      active = reply.to;
      if (!t.agents.some(a => a.name === active)) return finish('nobody fits');
      moves++;
      ports.passed?.('handed-over', agent.name, active, agent.name);
      await ports.handoffState?.write({ goal: spec.spec.goal, active, done, open, moves, refusals: refusals.slice(), history: history.slice() });
    }
    return finish('not checked');
  }
  let result = '', failures: Finding[] = [], previous: { result: string; checks: string[] } | undefined;
  for (let round = 0; round < t.maxRounds && !ports.signal?.aborted; round++) {
    const made = await launch(t.make.body, JSON.stringify({ goal: spec.spec.goal, previousResult: result, failedChecks: failures, protocol: 'Return the result as text.' }), 'make');
    if (made === null) return { status: 'not checked', result, openChecks: failures };
    result = made; failures = [];
    // A missing or broken measurement cannot be treated as a pass or delegated to opinion.
    for (const check of t.verify.checks) {
      if (!ports.check) return { status: 'not checked', result, openChecks: [{ check, evidence: 'measurement unavailable' }] };
      try {
        const measured = await ports.check(check, result, ports.signal);
        if (measured.status === 'not checked') return { status: 'not checked', result, openChecks: [{ check, evidence: measured.evidence }] };
        if (measured.status === 'failed') failures.push({ check, evidence: measured.evidence });
      } catch { return { status: 'not checked', result, openChecks: [{ check, evidence: 'measurement failed to run' }] }; }
    }
    if (!failures.length) {
      // The verifier knows what was asked, and that a verdict is asked of it: without that it wrote an answer of its own, and good work ended «not checked» (12-29).
      const ask = { role: 'You did not take part. Judge the result of somebody else; do not do the work again.', goal: spec.spec.goal, result, checks: [...t.verify.checks, GOAL],
        meaning: `The checks were measured before you came. «${GOAL}» is yours: the result answers everything the goal asks for, and no claim in it is false. A gap the result names itself is a gap.`,
        protocol: 'Answer with one JSON object and nothing else: {"pass":true}, or {"pass":false,"check":"<one of the checks>","evidence":"<what is missing or false>"}' };
      let said = await launch(t.verify.body, JSON.stringify(ask), 'verify'), verdict = json(said);
      // Words instead of a verdict: asked once more, and told so. A verifier that did not come is not asked again here.
      if (said !== null && typeof verdict?.pass !== 'boolean' && !ports.signal?.aborted) { said = await launch(t.verify.body, JSON.stringify({ ...ask, noVerdict: said.slice(0, NO_VERDICT) }), 'verify'); verdict = json(said); }
      if (!verdict || typeof verdict.pass !== 'boolean') return { status: 'not checked', result, openChecks: t.verify.checks.map(check => ({ check, evidence: said === null ? 'verifier unavailable' : 'the verifier gave no verdict' })) };
      if (verdict.pass) return { status: 'done', result, openChecks: [] };
      if (typeof verdict.check !== 'string' || ![...t.verify.checks, GOAL].includes(verdict.check) || typeof verdict.evidence !== 'string') return { status: 'not checked', result, openChecks: [] };
      failures.push({ check: verdict.check, evidence: verdict.evidence });
    }
    if (previous?.result === result && failures.some(f => previous!.checks.includes(f.check))) return { status: 'unchanged failure', result, openChecks: failures };
    previous = { result, checks: failures.map(f => f.check) };
    if (round + 1 < t.maxRounds && !ports.signal?.aborted) ports.passed?.('sent-back', 'verify', 'make', failures[0]!.check);
  }
  return { status: 'round limit', result, openChecks: failures };
}
