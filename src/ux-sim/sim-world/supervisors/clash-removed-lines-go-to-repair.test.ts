import { expect, test } from 'bun:test';
import { simWorldScenarios } from './clash-removed-lines-go-to-repair.js';

test('removed-line clash goes to repair in the collecting turn', async () => {
  expect(await simWorldScenarios[0]!.run({ recorder: { event() {} } } as never)).toEqual({ ok: true });
}, 180_000);
