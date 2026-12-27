import { jsonAnswer } from './json-answer.js';
import type { UnionSpec } from './types.js';
import type { PatternPorts, PatternRecord } from './run.js';

type Handoff = Extract<UnionSpec['spec']['topology'], { pattern: 'handoff' }>;
type Verify = Extract<UnionSpec['spec']['topology'], { pattern: 'generator-verifier' }>;
type Finding = { check: string; evidence: string };

/** Each launch is a new child conversation. Outputs use the JSON protocol described in UNION-SPEC. */
export async function runHandoffVerify(spec: UnionSpec, ports: PatternPorts, attempts: PatternRecord['attempts']): Promise<NonNullable<PatternRecord['detail']>> {
  const t = spec.spec.topology as Handoff | Verify;
  let serial = 0;
  async function launch(pool: string, prompt: string) {
    const taskId = `pattern-${++serial}`;
    const row: PatternRecord['attempts'][number] = { who: `pool-${Object.keys(spec.spec.bodies).indexOf(pool) + 1}`, task: taskId, result: 'failed', sentBack: null };
    attempts.push(row);
    try {
      if (ports.signal?.aborted) { row.result = 'cancelled'; return null; }
      let onAbort: (() => void) | undefined;
      try {
        const cancelled = new Promise<null>(resolve => {
          onAbort = () => resolve(null);
          ports.signal?.addEventListener('abort', onAbort, { once: true });
        });
        const r = await Promise.race([ports.launch({ needs: spec.spec.bodies[pool]!.needs, task: { taskId, description: 'Pattern step', prompt, subagentType: 'general-purpose', depth: 0 } }, ports.signal), cancelled]);
        row.result = !r || ports.signal?.aborted ? 'cancelled' : r.ok ? 'ok' : 'failed';
        return r?.ok && !ports.signal?.aborted ? r.output : null;
      } finally {
        if (onAbort) ports.signal?.removeEventListener('abort', onAbort);
      }
    } catch { if (ports.signal?.aborted) row.result = 'cancelled'; return null; }
  }
  function json(s: string | null): any { try { return s === null ? null : jsonAnswer(s); } catch { return null; } }
  if (t.pattern === 'handoff') {
    const saved = await ports.handoffState?.read();
    if (saved && (saved.goal !== spec.spec.goal || !t.agents.some(a => a.name === saved.active) || !Number.isSafeInteger(saved.moves) || saved.moves < 0 || saved.moves > t.maxHandoffs)) throw new Error('Invalid handoff state');
    let active = saved?.active ?? t.first, done = saved?.done ?? '', open = saved?.open ?? spec.spec.goal, moves = saved?.moves ?? 0;
    const refusals: { agent: string; reason: string }[] = saved?.refusals.slice() ?? [];
    while (!ports.signal?.aborted) {
      const agent = t.agents.find(a => a.name === active);
      if (!agent) return { status: 'nobody fits', refusals };
      const reply = json(await launch(agent.body, JSON.stringify({ goal: spec.spec.goal, done, open, scope: agent.scope, protocol: 'JSON: {done,open,result} or {done,open,to,refusal}' })));
      if (!reply || typeof reply.done !== 'string' || typeof reply.open !== 'string') return { status: 'not checked', refusals };
      done = reply.done; open = reply.open;
      if (typeof reply.result === 'string') return { status: 'done', result: reply.result, refusals };
      if (typeof reply.to !== 'string' || typeof reply.refusal !== 'string') return { status: 'not checked', refusals };
      refusals.push({ agent: active, reason: reply.refusal });
      if (++moves > t.maxHandoffs || refusals.some(r => r.agent === reply.to)) return { status: 'nobody fits', refusals };
      active = reply.to;
      if (!t.agents.some(a => a.name === active)) return { status: 'nobody fits', refusals };
      await ports.handoffState?.write({ goal: spec.spec.goal, active, done, open, moves, refusals: refusals.slice() });
    }
    return { status: 'not checked', refusals };
  }
  let result = '', failures: Finding[] = [], previous: { result: string; checks: string[] } | undefined;
  for (let round = 0; round < t.maxRounds && !ports.signal?.aborted; round++) {
    const made = await launch(t.make.body, JSON.stringify({ goal: spec.spec.goal, previousResult: result, failedChecks: failures, protocol: 'Return the result as text.' }));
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
      const verdict = json(await launch(t.verify.body, JSON.stringify({ result, checks: t.verify.checks, protocol: 'JSON: {pass:boolean,check?:string,evidence?:string}' })));
      if (!verdict || typeof verdict.pass !== 'boolean') return { status: 'not checked', result, openChecks: t.verify.checks.map(check => ({ check, evidence: 'verifier unavailable' })) };
      if (verdict.pass) return { status: 'done', result, openChecks: [] };
      if (typeof verdict.check !== 'string' || !t.verify.checks.includes(verdict.check) || typeof verdict.evidence !== 'string') return { status: 'not checked', result, openChecks: [] };
      failures.push({ check: verdict.check, evidence: verdict.evidence });
    }
    if (previous?.result === result && failures.some(f => previous!.checks.includes(f.check))) return { status: 'unchanged failure', result, openChecks: failures };
    previous = { result, checks: failures.map(f => f.check) };
  }
  return { status: 'round limit', result, openChecks: failures };
}
