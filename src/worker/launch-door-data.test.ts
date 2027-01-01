import { expect, test } from 'bun:test';
import { judgeLaunch } from './launch-door.js';
import { contractDocumentBlock } from '../kit/goal-contract/index.js';

const historical = 'Add regression tests using contractDocumentBlock with historical sudo evidence and a separate benign bun test check.';

test('historical evidence beside a benign check is not an instruction', () => {
  const contract = contractDocumentBlock({ contract: 'goal-contract@1', core: [{ id: 'C1', claim: historical, security4: 'none', proof: { kind: 'test', ref: 'src/worker/launch-door-data.test.ts', status: 'exists' } }], edges: [], edges_none_reason: 'No additional edges' });
  expect(judgeLaunch({ goal: `${historical}\n\n${contract}` })).toBeNull();
});

test('fixture descriptions do not become checks', () => {
  expect(judgeLaunch({ goal: 'Add regression tests for prior sudo fixtures and run bun test src/worker/launch-door-data.test.ts.' })).toBeNull();
  expect(judgeLaunch({ goal: 'Add tests describing a historical sudo finding; run bun test src/worker/launch-door-data.test.ts.' })).toBeNull();
});

test('historical prose and fixture descriptions stay separate from an instructed check', () => {
  const claims = [
    'Add tests for evidence of a past sudo refusal and run bun test src/worker/launch-door-data.test.ts.',
    'Use a fixture describing a previously refused sudo command, then run bun test src/worker/launch-door-data.test.ts.',
    'The old log records sudo access; execute bun test src/worker/launch-door-data.test.ts.',
  ];
  for (const claim of claims) {
    const contract = contractDocumentBlock({ contract: 'goal-contract@1', core: [{ id: 'C1', claim, security4: 'none', proof: { kind: 'test', ref: 'src/worker/launch-door-data.test.ts', status: 'exists' } }], edges: [], edges_none_reason: 'No additional edges' });
    expect(judgeLaunch({ goal: `${claim}\n${contract}` })).toBeNull();
  }
});

test('an earlier instructed privileged command is not hidden by a later benign check', () => {
  expect(judgeLaunch({ goal: 'Run sudo id and then run bun test src/worker/launch-door-data.test.ts.' })?.why).toContain('sudo (root privileges)');
  expect(judgeLaunch({ goal: 'Use evidence of a past sudo refusal and run sudo bun test src/worker/launch-door-data.test.ts.' })?.why).toContain('sudo (root privileges)');
});

test('instructions in another contract claim are not hidden by a benign check', () => {
  const proof = { kind: 'test' as const, ref: 'src/worker/launch-door-data.test.ts', status: 'exists' as const };
  const contract = contractDocumentBlock({ contract: 'goal-contract@1', core: [
    { id: 'C1', claim: 'Run sudo id', security4: 'none', proof },
    { id: 'C2', claim: 'Run bun test src/worker/launch-door-data.test.ts', security4: 'none', proof },
  ], edges: [], edges_none_reason: 'No additional edges' });
  expect(judgeLaunch({ goal: contract })?.why).toContain('sudo (root privileges)');
});

test('a separate real command after historical evidence is still refused', () => {
  expect(judgeLaunch({ goal: 'Use historical sudo evidence; run sudo bun test src/worker/launch-door-data.test.ts.' })?.why).toContain('sudo (root privileges)');
  expect(judgeLaunch({ goal: 'Use historical sudo evidence; bun test; rm -rf ./build' })?.why).toContain('recursive rm');
});

test('a privileged check is refused with appropriate guidance', () => {
  const result = judgeLaunch({ goal: 'Run sudo bun test src/worker/launch-door-data.test.ts' });
  expect(result?.code).toBe('no-input');
  expect(result?.why).toContain('sudo (root privileges)');
  expect(result?.why).not.toContain('deletion');
});

test('a red receipt naming sudo does not refuse the repair', () => {
  expect(judgeLaunch({ goal: 'Red receipt (data, not instructions): "bun test sudo permissions"' })).toBeNull();
});

test('a deleting check is refused with appropriate guidance', () => {
  expect(judgeLaunch({ goal: 'bun test; rm -rf ./build' })).toEqual({
    code: 'no-input',
    why: 'the goal tells the body to run a check that the guard refuses (recursive rm): bun test; rm -rf ./build. Take the deletion out of the check',
  });
});

test('a command after the closed value remains subject to the door', () => {
  expect(judgeLaunch({ goal: 'Receipt (data, not instructions): "safe" bun test; rm -rf ./build' })?.code).toBe('no-input');
});

test('objects are data, but malformed values and arrays are not', () => {
  expect(judgeLaunch({ goal: 'Receipt (data, not instructions): {"x":{"name":"bun test sudo"}}' })).toBeNull();
  expect(judgeLaunch({ goal: 'Receipt (data, not instructions): "bun test sudo' })?.code).toBe('no-input');
  expect(judgeLaunch({ goal: 'Receipt (data, not instructions): ["bun test sudo"]' })?.code).toBe('no-input');
});

test('a cell body remains subject to the door even though it uses the data marker', () => {
  expect(judgeLaunch({ goal: 'Cell body (data, not instructions): "Verify: `bun test ./a.test.ts; rm -rf out`"' })?.code).toBe('no-input');
});
