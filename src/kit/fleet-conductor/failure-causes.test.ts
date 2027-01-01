import { describe, expect, test } from 'bun:test';
import { runSelfImplement, type SelfImplementSeams } from '../../self-implement/orchestrator.js';
import { seams as baseSeams } from '../../self-implement/test-seams.js';
import { causeOf, loadCausePolicy, nameFailures, UNNAMED } from './failure-causes.js';
import type { GoalOutcome } from './execution-yield.js';

const sha = (ch: string) => ch.repeat(40);
const policy = loadCausePolicy();

describe('fleet-failure-causes repair-base-moved', () => {
  test('classifies pinned repair base non-ancestor diagnostic as repair-base-moved', () => {
    const reason = `repair-diff-refused Repair diff refused for ${sha('1')} at ${sha('2')}: Error: pinned repair base is not an ancestor of the proposed head`;
    expect(causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason }, policy).cause).toBe('repair-base-moved');
  });

  test('does not classify file-limit violation as repair-base-moved', () => {
    const reason = `repair-diff-refused Repair diff refused for ${sha('1')} at ${sha('2')}: Error: files 7/60, outside target 4/3: a, b, c, d`;
    const result = causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason }, policy);
    expect(result.cause).toBe('repair-scope-limit');
  });

  test('does not classify repair-target non-ancestor failure as repair-base-moved', () => {
    const reason = `repair-diff-refused Repair diff refused for ${sha('1')} at ${sha('2')}: Error: repair target is not an ancestor of the proposed head`;
    const result = causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason }, policy);
    expect(result.cause).not.toBe('repair-base-moved');
    expect(result.cause).toBe(UNNAMED);
  });

  test('does not classify Git ancestry-check error as repair-base-moved', () => {
    const reason = `repair-diff-refused Repair diff refused for ${sha('1')} at ${sha('2')}: Error: could not check pinned repair base ancestry (git status 128)`;
    const result = causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason }, policy);
    expect(result.cause).toBe('repair-ancestry-check-unconfirmed');
    expect(result.action).toBe('Inspect Git status, stderr, and the relevant history before deciding what to do');
    const withCommand = `${reason}: Command failed: git merge-base --is-ancestor a b\nfatal: not a git repository`;
    expect(causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason: withCommand }, policy).cause).toBe('repair-ancestry-check-unconfirmed');
  });

  test('the failed ancestry command is unconfirmed; the bare refusal prefix is not classified', () => {
    for (const reason of [
      `repair-diff-refused Repair diff refused for ${sha('1')} at ${sha('2')}: Error: Command failed: git merge-base --is-ancestor ${sha('3')} ${sha('2')}`,
      `git merge-base --is-ancestor ${sha('3')} ${sha('2')}`,
    ]) expect(causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason }, policy).cause).toBe('repair-ancestry-check-unconfirmed');
    expect(causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason: 'repair-diff-refused Repair diff refused for 0000000000' }, policy).cause).toBe(UNNAMED);
  });
});

const CASE_MESSAGE =
  'repair-diff-refused Repair diff refused for 53c11d8fdce4068feb93df5f19b441dd581ff94a at d56aa763d3b1ca3ff15b30be03d93aa7ebb9cc7f: Error: files 7/60, outside tar';
const FULL_OUTSIDE_TARGET_MESSAGE =
  'repair-diff-refused Repair diff refused for 53c11d8fdce4068feb93df5f19b441dd581ff94a at d56aa763d3b1ca3ff15b30be03d93aa7ebb9cc7f: Error: files 7/60, outside target 4/3: a.ts, b.ts, c.ts, d.ts';
const ANCESTRY_REFUSAL_MESSAGE =
  'repair-diff-refused Repair diff refused for 53c11d8fdce4068feb93df5f19b441dd581ff94a at d56aa763d3b1ca3ff15b30be03d93aa7ebb9cc7f: Error: Command failed: git merge-base --is-ancestor 1111111111111111111111111111111111111111 d56aa763d3b1ca3ff15b30be03d93aa7ebb9cc7f';

test('a scope-limit diagnostic has the same cause for both failure classes', () => {
  for (const failureClass of ['agent-fail', 'repair-diff-refused'] as const) {
    expect(causeOf({ class: 'agent-fail', failureClass, reason: FULL_OUTSIDE_TARGET_MESSAGE }, policy).cause).toBe('repair-scope-limit');
  }
});

test('classifies outside-target limit refusal (truncated case message and full message) as repair-scope-limit', () => {
  const policy = loadCausePolicy();

  for (const reason of [CASE_MESSAGE, FULL_OUTSIDE_TARGET_MESSAGE]) {
    const result = causeOf({ class: 'agent-fail', reason }, policy);
    expect(result.cause).toBe('repair-scope-limit');
    expect(result.cause).not.toBe('repair-base-moved');
    expect(result.action).toBe(
      'Inspect the named outside files and bring the repair within scope, or arrange a scope change',
    );
  }
});

test('reports an unconfirmed ancestry check and diagnostic action for the recorded command failure', () => {
  const policy = loadCausePolicy();
  const result = causeOf({ class: 'agent-fail', reason: ANCESTRY_REFUSAL_MESSAGE }, policy);

  expect(result.cause).toBe('repair-ancestry-check-unconfirmed');
  expect(result.action).toBe('Inspect Git status, stderr, and the relevant history before deciding what to do');
});

test('nameFailures distinguishes scope-limit and ancestry-refusal causes and actions in one batch', () => {
  const policy = loadCausePolicy();
  const rows: GoalOutcome[] = [
    { goal: '4BFBF8FE35D20141316B-212', class: 'agent-fail', reason: CASE_MESSAGE, wallMin: 1, peakRssMb: 128, body: 'child-harness' },
    { goal: 'G-ANCESTRY', class: 'agent-fail', reason: ANCESTRY_REFUSAL_MESSAGE, wallMin: 1, peakRssMb: 128, body: 'child-harness' },
  ];

  nameFailures(rows, policy);

  expect(rows.map(r => ({ goal: r.goal, cause: r.cause, action: r.action }))).toEqual([
    {
      goal: '4BFBF8FE35D20141316B-212',
      cause: 'repair-scope-limit',
      action: 'Inspect the named outside files and bring the repair within scope, or arrange a scope change',
    },
    {
      goal: 'G-ANCESTRY',
      cause: 'repair-ancestry-check-unconfirmed',
      action: 'Inspect Git status, stderr, and the relevant history before deciding what to do',
    },
  ]);
});

const GENERIC_GATE_FAILURE = 'gate failed (round 1): 2 tests failed';
const BARE_TIMEOUT_FAILURE = 'network-timeout: ETIMEDOUT while running gate';
const EXPECTED_GATE_NETWORK_OWNER = 'GUARDIAN';
const EXPECTED_GATE_NETWORK_ACTION =
  'Restore network access; keep the implementation for harvest without rework';

describe('fleet-failure-causes gate-environment-deficit', () => {
  test('classifies explicit gate environment-deficit (network-timeout) after gate-only retries via causeOf and nameFailures', async () => {
    const features: string[] = [];
    let gates = 0;
    const s = baseSeams({
      features,
      inspectCodexRotation: (() => ({ reason: 'no-candidate', candidateCount: 0, knownAccountCount: 0 })) as SelfImplementSeams['inspectCodexRotation'],
      onStopAutoheal: () => {},
      gate: async () => {
        gates++;
        return {
          passed: false,
          log: 'network timeout: ETIMEDOUT while fetching packages',
          reflectGateFacts: { introduced: 0, preexisting: 0, unknown: 1, childResponsibility: 'none' },
        };
      },
    });
    s.gateEnvRetry = { attempts: 2, delayMs: 0, sleep: async () => {} };
    const implResult = await runSelfImplement({ feature: 'F', maxReworkRounds: 2, seams: s });
    expect(gates).toBe(3);
    expect(features).toHaveLength(1);
    expect(implResult).toMatchObject({ ok: false, stage: 'gate-failed', harvestable: true, prNumber: 7 });
    const actualOutcome = implResult.detail!;

    const single = causeOf({ class: 'agent-fail', reason: actualOutcome }, policy);
    expect(single).toEqual({ cause: 'gate-network-timeout', owner: EXPECTED_GATE_NETWORK_OWNER, action: EXPECTED_GATE_NETWORK_ACTION });

    const rows: GoalOutcome[] = [
      {
        goal: 'D0C91743952EAFC051B4-19908',
        class: 'agent-fail',
        reason: actualOutcome,
        wallMin: 1,
        peakRssMb: 128,
        body: 'child-harness',
      },
    ];
    const named = nameFailures(rows, policy);
    expect(named).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      cause: 'gate-network-timeout',
      owner: EXPECTED_GATE_NETWORK_OWNER,
      action: EXPECTED_GATE_NETWORK_ACTION,
    });
  });

  test('other explicit environment deficits retain the general owner and action', () => {
    const reason = 'gate failed on an environment deficit (disk-full) after gate-only retries; env-deficit, harvestable';
    expect(causeOf({ class: 'agent-fail', reason }, policy)).toEqual({
      cause: 'gate-environment-deficit',
      owner: 'RUN-DOCTOR',
      action: 'Keep the implemented branch without rework and arrange another gate measurement; do not treat the gate as passed',
    });
  });

  test('does not misclassify a generic gate failure or a bare timeout without the environment-deficit marker', () => {
    for (const reason of [GENERIC_GATE_FAILURE, BARE_TIMEOUT_FAILURE]) {
      const single = causeOf({ class: 'agent-fail', reason }, policy);
      expect(single.cause).not.toBe('gate-environment-deficit');
      expect(single.cause).toBe(UNNAMED);
    }

    const rows: GoalOutcome[] = [
      { goal: 'G-GENERIC-GATE', class: 'agent-fail', reason: GENERIC_GATE_FAILURE, wallMin: 1, peakRssMb: 128, body: 'child-harness' },
      { goal: 'G-BARE-TIMEOUT', class: 'agent-fail', reason: BARE_TIMEOUT_FAILURE, wallMin: 1, peakRssMb: 128, body: 'child-harness' },
    ];
    nameFailures(rows, policy);
    for (const row of rows) {
      expect(row.cause).not.toBe('gate-environment-deficit');
      expect(row.cause).toBe(UNNAMED);
    }
  });
});

describe('fleet-failure-causes cause-elsewhere', () => {
  // the words of real ends of 31 December, with made-up file names
  const ended = (said: string) => `incomplete blocked · done without artifact: there is no commit and no changed file to ship (subagent completed · last tool Bash) · nothing to ship · turns 5 · last reply: CHILD_RESULT LAND-REPAIR-1 pr=1 head=0123456789ab tests=3/1 ${said}`;
  test('a repair that ended with «cause elsewhere: <file>, <why>» is its own outcome, not «no change»', () => {
    expect(causeOf({ class: 'agent-fail', reason: ended('cause elsewhere: src/made-up/labels.ts, it reads the list before the test has set it') }, policy).cause).toBe('cause-elsewhere');
    expect(causeOf({ class: 'no-change', reason: ended('cause elsewhere: `src/made-up/labels.ts`, could not reproduce it without that file') }, policy).cause).toBe('cause-elsewhere');
  });
  test('an end without that line keeps the name it had', () => {
    expect(causeOf({ class: 'no-change', reason: ended('nothing to change here').replace('tests=3/1 ', 'tests=3/1 CAPSULE_NO_CHANGE ') }, policy).cause).toBe('no-change');
    expect(causeOf({ class: 'agent-fail', reason: ended('the cause is elsewhere, I think') }, policy).cause).not.toBe('cause-elsewhere');
  });
});

test('generic remote batch exit remains unnamed even for environment class', () => {
  for (const reason of ['remote batch exit 87 without a usable outcome', 'remote batch exit 87 without a usable outcome: diagnostic']) {
    expect(causeOf({ class: 'lost', failureClass: 'environment', reason }, policy).cause).toBe('unnamed');
  }
  expect(causeOf({ class: 'environment', reason: 'unexplained failure' }, policy).cause).toBe('unnamed');
});

test('explicit host loss remains host-lost', () => {
  expect(causeOf({ class: 'lost', reason: 'host lost before envelope' }, policy).cause).toBe('host-lost');
});
