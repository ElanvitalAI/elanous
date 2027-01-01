import { expect, test } from 'bun:test';
import { setDefaultTimeout } from 'bun:test';
import { simWorldScenarios } from './TERMINALS-SPLIT-SIMPLY.js';

setDefaultTimeout(60_000);

test('TERMINALS-SPLIT-SIMPLY: core terminal split scene', async () => {
  for (const seed of [17, 29]) {
    const events: { name: string; data: { ok?: boolean } }[] = [];
    const outcome = await simWorldScenarios[0]!.run({
      seed,
      universeRoot: '',
      recorder: { event: (name: string, data: { ok?: boolean }) => events.push({ name: name.replace('desktop.terminals-split-simply.', ''), data }) },
    } as never);
    expect(outcome).toEqual({ ok: true });
    const count = (name: string) => events.filter((event) => event.name === name).length;
    // Both ways to split, to both sides, each with two real shells; Ctrl+D and the window layout once.
    expect({ split: count('shipped-split'), shells: count('server-shells'), eof: count('windows-eof'), layout: count('window-layout') })
      .toEqual({ split: 4, shells: 4, eof: 1, layout: 1 });
    const checks = events.filter((event) => event.name === 'check');
    expect(checks).not.toEqual([]);
    expect(checks.filter((event) => !event.data.ok)).toEqual([]);
  }
});
