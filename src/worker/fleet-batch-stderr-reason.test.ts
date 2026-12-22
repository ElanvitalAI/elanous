import { expect, test } from 'bun:test';
import { classifyCapsuleStage } from './capsule-stage.js';
import { stderrReason } from './fleet-batch-remote.js';
import { requireLiveCapsuleBrain } from './fleet-capsule-brain.js';

const relayEnv = { ELANOUS_CAPSULE_PROD_DISPATCH: '1', ELANOUS_LLM_MODEL: 'hq:agy' };
const thrown = (env: Record<string, string>): string => { try { requireLiveCapsuleBrain(env); return ''; } catch (e) { return String((e as Error).message); } };
const code = (stderr: string) => classifyCapsuleStage({ state: 'failed', summary: `worker batch exited 1 without a valid receipt: ${stderrReason(stderr)}` });

test('a relay brain without its address is named, also when the shell echoes the launch line after it', () => {
  const stderr = ['86 | export function requireLiveCapsuleBrain(env) {', `error: ${thrown(relayEnv)}`, '      at spawn (/x/fleet-child-harness.ts:1:101)', 'Bun v1.4.2 (Linux arm64)',
    `[1]+  Exit 1                  ELANOUS_CAPSULE_SHIP='hq' ${'ELANOUS_PADDING=1 '.repeat(60)}eln fleet batch --goals-file - --json <<< "$goal"`].join('\n');
  expect(stderr.slice(-500)).not.toContain('relay URL missing');
  expect(code(stderr)).toMatchObject({ stage: 'S4', reason: 'brain/relay-unreachable' });
});

test('a missing login keeps its own name, and stderr without an error line keeps its tail', () => {
  expect(thrown({ ...relayEnv, ELANOUS_LLM_MODEL: 'no-such-model' })).toContain('unavailable credential');
  expect(stderrReason(`${'x'.repeat(600)}\nlast words`)).toEndWith('last words');
  expect(code('')).toMatchObject({ stage: 'S10', reason: 'harvest/receipt-unparsed' });
});
