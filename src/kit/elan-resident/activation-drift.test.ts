import { expect, test } from 'bun:test';
import { activationVerdict } from './contract.js';

const base = { runningSha: 'abcdef123456', startedAtMs: 2000, deployedSha: 'abcdef123456', deployedAtMs: 1000 };

test('unavailable running or deployed revisions cannot prove current', () => {
  for (const runningSha of [null, '', 'unknown', 'broken-line', 'not-a-sha']) {
    expect(activationVerdict({ ...base, runningSha }, 3000, 5).state).toBe('unknown');
    expect(activationVerdict({ ...base, runningSha, startedAtMs: 500 }, 602000, 5).state).toBe('unknown');
  }
  for (const deployedSha of [null, '', 'unknown']) {
    expect(activationVerdict({ ...base, deployedSha }, 3000, 5).state).toBe('unknown');
  }
});

test('invalid or future process and deployment timestamps cannot prove current', () => {
  for (const startedAtMs of [0, -1, NaN, Infinity, 3001]) {
    expect(activationVerdict({ ...base, startedAtMs }, 3000, 5).state).toBe('unknown');
  }
  for (const deployedAtMs of [0, -1, NaN, Infinity, 3001]) {
    expect(activationVerdict({ ...base, deployedAtMs }, 3000, 5).state).toBe('unknown');
  }
  expect(activationVerdict(base, NaN, 5).state).toBe('unknown');
});

test('known matching and mismatched revisions retain their activation verdicts', () => {
  expect(activationVerdict(base, 3000, 5).state).toBe('current');
  expect(activationVerdict({ ...base, runningSha: 'abcdef1' }, 3000, 5).state).toBe('current');
  expect(activationVerdict({ ...base, runningSha: 'fedcba654321' }, 602000, 5).state).toBe('stale');
});
