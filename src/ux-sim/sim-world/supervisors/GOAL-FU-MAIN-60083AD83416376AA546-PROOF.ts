// GOAL-FU-MAIN-60083AD83416376AA546-PROOF — prove the SILENT-TURN-CLOCKS guard with synthetic source events.
// 칸: FU-MAIN-60083AD83416376AA546 · SCENE-AUTHOR-5C387B85A389820B56EF2B69
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mock } from 'bun:test';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

mock.module('bun:test', () => ({ afterEach() {}, describe() {}, test() {}, expect() { return {}; } }));
const { findSilentTurnClockViolations } = await import('../../../llm/acp-llm/silent-turn-clocks.sim.test.js');

const ALLOWLISTED_FILE = 'src/llm/brain-relay/server.ts';
const ALLOWLISTED_SOURCE = 'setTimeout(cancel, deps.policy().toolSeatKeepSec * 1000);';
const MUTATED_SOURCE = 'setTimeout(cancel, (deps.policy().toolSeatKeepSec * 1000) + 1);';
const FIXTURE_FILE = 'src/llm/brain-relay/relay-overlap-fixture.ts';
const FIXTURE_SOURCE = 'const policy = { turn_timeout_sec: 30 };';
const FIXTURE_FAILURE = `${FIXTURE_FILE}:1: hardcoded turn limit (turn_timeout_sec: 30)`;
const MUTATION_FAILURE = `${ALLOWLISTED_FILE}:1: clock not on the allowlist ((deps.policy().toolSeatKeepSec * 1000) + 1)`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-60083AD83416376AA546-PROOF',
  title: 'Prove the silent-turn clock guard rejects unallowlisted relay clocks',
  async run(ctx) {
    const cases = [
      { label: 'allowlisted-policy-clock', file: ALLOWLISTED_FILE, source: ALLOWLISTED_SOURCE, expected: [] },
      { label: 'pinned-main-fixture-failure', file: FIXTURE_FILE, source: FIXTURE_SOURCE, expected: [FIXTURE_FAILURE] },
      { label: 'repair-disabled-mutation-failure', file: ALLOWLISTED_FILE, source: MUTATED_SOURCE, expected: [MUTATION_FAILURE] },
    ] as const;

    for (const testCase of cases) {
      const path = join(ctx.universeRoot, testCase.label + '.ts');
      writeFileSync(path, testCase.source + '\n');
      const observed = findSilentTurnClockViolations(testCase.file, readFileSync(path, 'utf8'));
      ctx.recorder.event('silent-turn-clocks.case', {
        label: testCase.label,
        file: testCase.file,
        observed,
        expected: testCase.expected,
      });
      if (JSON.stringify(observed) !== JSON.stringify(testCase.expected)) {
        return simWorldFailure(`${testCase.label}: expected ${JSON.stringify(testCase.expected)}, observed ${JSON.stringify(observed)}`);
      }
    }

    ctx.recorder.event('silent-turn-clocks.proof', {
      entryPoint: 'findSilentTurnClockViolations',
      syntheticCases: cases.length,
      mutation: 'unallowlisted clock expression is rejected',
    });
    return { ok: true };
  },
}];
