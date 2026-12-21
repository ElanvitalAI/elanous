import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-BROWSER-DEFAULT-TOOL-PROOF.js';

test('chat and harness browser tasks through authenticated loopback', async () => {
  expect(await simWorldScenarios[0]!.run({ universeRoot: tmpdir() } as SimWorldScenarioContext)).toEqual({ ok: true });
}, 60000);
