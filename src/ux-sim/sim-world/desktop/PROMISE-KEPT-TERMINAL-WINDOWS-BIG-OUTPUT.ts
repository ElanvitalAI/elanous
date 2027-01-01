// PROMISE-KEPT-TERMINAL-WINDOWS-BIG-OUTPUT — the landed terminal promise is measured through the shipped path.
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { simWorldScenarios as originalScenarios } from './TERMINAL-WINDOWS-BIG-OUTPUT.js';

type Measurement = { run?: number; attempts?: number[]; bytes?: number; messages?: number; maxChunk?: number };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-TERMINAL-WINDOWS-BIG-OUTPUT',
  title: 'The shipped terminal path shows 5 MB in two seconds three times, stops mid-print, and keeps the last line',
  async run(ctx) {
    const measurements: Measurement[] = [];
    const steps: string[] = [];
    const recorder = {
      ...ctx.recorder,
      event(kind: string, data?: Readonly<Record<string, unknown>>) {
        if (kind === 'terminal-windows-big-output:5mb-ends') measurements.push(data as Measurement | undefined ?? {});
        ctx.recorder.event(kind, data);
      },
      step(node: string, round?: number | null) {
        steps.push(node);
        ctx.recorder.step(node, round);
      },
    };
    const outcome = await originalScenarios[0]!.run({ ...ctx, recorder } as SimWorldScenarioContext);
    if (!outcome.ok) return outcome;

    const failures: string[] = [];
    const check = (name: string, observed: unknown, expected: unknown): void => {
      ctx.recorder.event('promise-kept-terminal-windows-big-output:check', { name, observed, expected });
      if (JSON.stringify(observed) !== JSON.stringify(expected)) {
        failures.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      }
    };
    const elapsed = measurements.map((row) => row.attempts?.at(-1) ?? null);
    const observed = {
      runs: measurements.map((row) => row.run),
      bytes: measurements.map((row) => row.bytes),
      elapsedMs: elapsed,
      withinBudget: elapsed.every((ms) => ms !== null && ms < 2000),
      atLeastFiveMb: measurements.every((row) => (row.bytes ?? 0) >= 5 * 1024 * 1024),
    };
    const expected = { runs: [1, 2, 3], minimumBytes: 5 * 1024 * 1024, maximumElapsedMs: 2000 };
    ctx.recorder.event('promise-kept-terminal-windows-big-output:check', { name: 'three 5 MB measurements finish within two seconds', observed, expected });
    if (JSON.stringify(observed.runs) !== JSON.stringify(expected.runs) || !observed.atLeastFiveMb || !observed.withinBudget) {
      failures.push(`three 5 MB measurements finish within two seconds: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    }
    check('the original checks include Stop while output runs', steps.includes('stop-while-it-prints'), true);
    check('the original checks include the last line on screen', steps.includes('last-line-on-screen'), true);
    check('the original checks include the exit tail flush', steps.includes('tail-flushed-on-exit'), true);
    return failures.length === 0
      ? { ok: true }
      : ({ ok: false, reason: 'promise-check-failed', diff: failures.join('\n') } satisfies SimWorldScenarioOutcome);
  },
}];
