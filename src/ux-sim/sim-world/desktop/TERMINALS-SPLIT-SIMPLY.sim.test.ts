import { expect, test } from 'bun:test';
import { simWorldScenarios } from './TERMINALS-SPLIT-SIMPLY.js';

test('TERMINALS-SPLIT-SIMPLY: core terminal split scene', async () => {
  for (const seed of [17, 29]) {
    const events: unknown[] = [];
    const outcome = await simWorldScenarios[0]!.run({
      seed,
      universeRoot: '',
      recorder: { event: (_name: string, data: unknown) => events.push(data) },
    } as never);
    expect(outcome).toEqual({ ok: true });
    expect(events).toHaveLength(12);
  }
});
