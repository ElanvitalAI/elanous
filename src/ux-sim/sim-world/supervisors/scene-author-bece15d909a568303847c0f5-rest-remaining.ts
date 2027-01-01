// SCENE-AUTHOR-BECE15D909A568303847C0F5-REST-REMAINING — Prove the FU-MAIN conductor path with synthetic events
// The target proof is the real conductor entry point. Keep this registered scene as a pinned caller so disabling
// the proof's literal checks makes this scene red instead of allowing a scaffold or shadow implementation to pass.
import { simWorldScenarios as goalProofScenarios } from './GOAL-FU-MAIN-993F2DADCAC8BBF452B9-PROOF.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-AUTHOR-BECE15D909A568303847C0F5-REST-REMAINING',
  title: 'The landed conductor proof checks the newest repairs and feature share',
  async run(ctx) {
    const events: Array<{ kind: string; value: unknown }> = [];
    const recorder = {
      ...ctx.recorder,
      step: (name: string) => ctx.recorder.step(name),
      event: (kind: string, value?: Readonly<Record<string, unknown>>) => { events.push({ kind, value }); ctx.recorder.event(kind, value); },
    };
    ctx.recorder.step('run-landed-proof');
    ctx.recorder.step('real-goal-proof-entry');
    const result = await goalProofScenarios[0]!.run({ ...ctx, recorder } as SimWorldScenarioContext);
    ctx.recorder.event('goal-proof-result', result);
    const selections = events.filter(e => e.kind === 'selected-batch');
    const selected = selections[0]?.value as { actual?: unknown; ok?: unknown } | undefined;
    const expected = ['FEAT-Q0', 'FEAT-Q1', 'FEAT-Q2', 'LAND-REPAIR-505', 'LAND-REPAIR-506', 'LAND-REPAIR-507'];
    const ok = result.ok === true && selections.length === 1 && selected?.ok === true && JSON.stringify(selected.actual) === JSON.stringify(expected);
    ctx.recorder.event('remaining-check', { ok, result, selectionCount: selections.length, actual: selected?.actual, expected });
    if (!result.ok) return result;
    return ok ? { ok: true } : { ok: false, reason: 'landed conductor proof did not check the newest repair batch', diff: JSON.stringify({ result, actual: selected?.actual, expected }) };
  },
}];
