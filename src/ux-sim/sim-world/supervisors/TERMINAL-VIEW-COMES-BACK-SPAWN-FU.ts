// Reuse the real XtermView/ACP browser harness, including its fake socket and delayed responses.
import { simWorldScenarios as desktop } from '../desktop/TERMINAL-VIEW-COMES-BACK-EVERY-TIME.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-VIEW-COMES-BACK-SPAWN-FU',
  title: 'A refused or late spawn still runs its start line once',
  async run(ctx) {
    const observations = new Map<string, unknown>();
    const recorder = new Proxy(ctx.recorder, {
      get(target, key) {
        if (key === 'event') return (kind: string, data?: Readonly<Record<string, unknown>>) => {
          target.event(kind, data);
          if (kind === 'desktop.terminal-recovery.check' && typeof data?.name === 'string') observations.set(data.name, data.observed);
        };
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const result = await desktop[0]!.run({ ...ctx, recorder });
    if (!result.ok) return result;
    const names = [
      'a refused start is asked again: output, input and the start line once',
      'a late first answer: output, input and the start line once',
    ];
    const failures: string[] = [];
    for (const [index, name] of names.entries()) {
      const all = observations.get(name) as Record<string, { asks?: unknown; starts?: unknown; shows?: unknown; typed?: unknown }> | undefined;
      const actual = all?.[index === 0 ? 'n1' : 'n2'];
      const ok = actual?.asks === 2 && actual.starts === 1 && actual.shows === true && actual.typed === true;
      ctx.recorder.event('supervisor.spawn.expectation', { name, expected: { asks: 2, starts: 1, shows: true, typed: true }, actual: actual ?? null, ok });
      if (!ok) failures.push(`${name}: ${JSON.stringify(actual ?? null)}`);
    }
    if (failures.length > 0) return simWorldFailure('spawn expectations failed', failures.join('; '));
    return { ok: true };
  },
}];
