import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-PASSKEY-HANDOFF-CARD-PROOF.js';

test('human-only challenges stop at the live browser entry point', async () => {
  const events: unknown[] = [];
  const ctx = { universeRoot: tmpdir(), recorder: { event: (_: string, data: unknown) => events.push(data) } };
  expect(await simWorldScenarios[0]!.run(ctx as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
  expect(events).toEqual([
    { reason: 'passkey', cards: 1, attempts: 0 }, // Source: 내부 문서 `GOAL-BROWSER-PASSKEY-HANDOFF-CARD` acceptance.
    { reason: 'push', cards: 1, attempts: 0 }, // Source: 내부 문서 `GOAL-BROWSER-PASSKEY-HANDOFF-CARD` acceptance.
    { reason: 'captcha', cards: 1, attempts: 0 }, // Source: 내부 문서 `GOAL-BROWSER-PASSKEY-HANDOFF-CARD` acceptance.
  ]);
}, 20000);
