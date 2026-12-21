import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-DESKTOP-BROWSER-AGENT-DOOR-PROOF.js';

test('desktop browser agent door through authenticated loopback', async () => {
  expect(await simWorldScenarios[0]!.run({ universeRoot: tmpdir() } as SimWorldScenarioContext)).toEqual({ ok: true });
}, 15000);
