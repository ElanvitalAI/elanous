// SIM-WORLD supervisors · MSG-THREAD-AUTO (0.4.7 P1 · OP/claude)
// Proves structured-field automatic thread binding:
// - 10 new-mail replies (without replyTo/correlationId) matching open counterparty requests on structured cell:/pr: refs
//   within policy window_ms -> 10/10 auto-bound to the exact thread & correlationId.
// - Unrelated mail (body-only prose mention, different cell, different counterparty, expired window) -> 0 bound.
import { resolve } from 'node:path';
import { MsgStore } from '../../../msg/msg-store.js';
import { defaultMsgThreadAutoPolicyPath, loadMsgThreadAutoPolicy } from '../../../msg/msg-thread-auto.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const POLICY_PATH = defaultMsgThreadAutoPolicyPath(REPO);
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneMsgThreadAuto(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const policy = loadMsgThreadAutoPolicy(POLICY_PATH);
  let clockMs = Date.parse('2026-12-01T12:00:00.000Z') + seed * 60_000;
  const store = new MsgStore(':memory:', { now: () => new Date(clockMs) });

  try {
    let boundReplies = 0;
    for (let i = 1; i <= 10; i += 1) {
      const cellRef = `cell:SIM-S${seed}-C${i}`;
      const seat = `HAND-${i}`;
      const req = store.post({
        from: 'DSP',
        to: seat,
        kind: 'request',
        intent: 'request',
        refs: [cellRef],
        body: `assign ${cellRef}`,
      });
      if (!req.correlationId) {
        return fail('request-missing-correlation', `i=${i} req=${req.id}`);
      }
      clockMs += 30_000;
      const rep = store.post({
        from: seat,
        to: 'DSP',
        kind: 'report',
        refs: [cellRef],
        body: `finished ${cellRef}`,
      });
      if (rep.replyTo === req.id && rep.correlationId === req.correlationId) {
        boundReplies += 1;
      } else {
        return fail('reply-not-auto-bound', `i=${i} expected=${req.id}/${req.correlationId} got=${rep.replyTo}/${rep.correlationId}`);
      }
    }

    // Unrelated probes: body-only mention, different cell, different counterparty, expired window
    const unrelated = [
      store.post({ from: 'HAND-1', to: 'DSP', kind: 'info', body: `prose mentions cell:SIM-S${seed}-C1 only` }),
      store.post({ from: 'HAND-1', to: 'DSP', kind: 'info', refs: [`cell:OTHER-S${seed}`], body: 'different cell' }),
      store.post({ from: 'HAND-2', to: 'TC', kind: 'info', refs: [`cell:SIM-S${seed}-C2`], body: 'different counterparty' }),
    ];
    clockMs += policy.windowMs + 60_000; // 출처: graphs/policies/msg-thread-auto.yaml
    unrelated.push(
      store.post({ from: 'HAND-3', to: 'DSP', kind: 'report', refs: [`cell:SIM-S${seed}-C3`], body: 'outside window' }),
    );
    const falseBindings = unrelated.filter((m) => m.replyTo !== undefined || m.correlationId !== undefined).length;
    if (boundReplies !== 10 || falseBindings !== 0) {
      return fail('binding-counts-mismatch', `boundReplies=${boundReplies} falseBindings=${falseBindings}`);
    }

    ctx.recorder.event('sup:msg-thread-auto', {
      seed,
      engine: ctx.engine,
      boundReplies,
      falseBindings,
    });
    return { ok: true };
  } finally {
    store.close();
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'MSG-THREAD-AUTO',
    title: 'MSG-THREAD-AUTO: 10 new-mail replies auto-bind to structured threads with 0 false bindings across 5 seeds',
    run: sceneMsgThreadAuto,
  },
];
