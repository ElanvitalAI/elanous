import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './post-land-security-from-main.js';

test(simWorldScenarios[0]!.title, async () => {
  let n = 7;
  const random = (): number => { n = (n * 48271) % 2147483647; return n / 2147483647; };
  expect(await simWorldScenarios[0]!.run({ random } as unknown as SimWorldScenarioContext)).toEqual({ ok: true });
}, 60_000);
