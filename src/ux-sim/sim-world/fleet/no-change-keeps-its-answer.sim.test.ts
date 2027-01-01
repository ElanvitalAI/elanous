import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { childHarnessIncompleteSummary, withImplementAbort } from '../../../worker/fleet-child-harness.js';
import { endAfterShip } from '../../../worker/capsule-ship-to-hq.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const seed of [1, 2]) test(`no-change keeps its answer, both engines, seed ${seed}`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'no-change-answer-'));
  try {
    const result = await runSimWorlds({ worldId: 'fleet', only: 'NO-CHANGE-KEEPS-ITS-ANSWER', engine: 'both', seed, stateRoot: root, runId: `seed-${seed}`, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.actual, row.verdict])).toEqual([['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass']]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('budget abort detail survives the no-change receipt, redacted and bounded', () => {
  const root = mkdtempSync(join(tmpdir(), 'budget-answer-'));
  const previous = process.env.ELANOUS_RUNTIME_ROOT;
  const dir = join(root, 'graphs', 'policies');
  try {
    mkdirSync(dir, { recursive: true });
    // source: graphs/policies/fleet-conductor.yaml — exercise the configurable bound.
    writeFileSync(join(dir, 'fleet-conductor.yaml'), 'autopsy:\n  no_change_answer_max_chars: 120\n');
    process.env.ELANOUS_RUNTIME_ROOT = root;
    const detail = `implement-abort=tool-budget-no-change · distinctive budget diagnostic sk-abcdefghijklmnopqrstuvwxyz1234567890 ${'x'.repeat(300)}`;
    const aborted = withImplementAbort({ state: 'blocked', reason: 'terminal aborted', turns: 1, sessionId: 'run-test', reply: '' }, detail, 'TEST');
    expect(childHarnessIncompleteSummary(aborted)).toContain('distinctive budget diagnostic');
    expect(childHarnessIncompleteSummary({ ...aborted, reply: `CHILD_CLOCK_LOCAL waiting\n${aborted.reply}` })).toContain('distinctive budget diagnostic');
    const end = endAfterShip(aborted, { branch: null, head: null, line: 'nothing to ship', noChange: { goal: 'TEST', base: 'a'.repeat(40) } });
    const summary = childHarnessIncompleteSummary(end);
    expect(summary).toContain('distinctive budget diagnostic');
    expect(summary).toContain('implement-abort=tool-budget-no-change');
    expect(summary).toContain(`CAPSULE_NO_CHANGE TEST base=${'a'.repeat(40)}`);
    expect(summary).not.toContain('sk-abcdefghijklmnopqrstuvwxyz1234567890');
    expect(summary).not.toContain('x'.repeat(120));
    expect(aborted.reply.split('\n').find(line => line.startsWith('Implementation detail: '))!.slice('Implementation detail: '.length).length).toBeLessThanOrEqual(120);
    const silent = childHarnessIncompleteSummary(endAfterShip(withImplementAbort({ ...aborted, reply: '', reason: 'terminal aborted' }, 'implement-abort=tool-budget-no-change', 'TEST'), { branch: null, head: null, line: 'nothing to ship', noChange: { goal: 'TEST', base: 'a'.repeat(40) } }));
    expect(silent).toContain('no body answer');
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_RUNTIME_ROOT; else process.env.ELANOUS_RUNTIME_ROOT = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test('no-change answer reads the relocated runtime policy and refuses a missing policy', () => {
  const root = mkdtempSync(join(tmpdir(), 'no-change-policy-'));
  const previous = process.env.ELANOUS_RUNTIME_ROOT;
  const dir = join(root, 'graphs', 'policies');
  const result = { state: 'blocked' as const, reason: 'aborted', turns: 1, sessionId: null, reply: '' };
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'fleet-conductor.yaml'), 'autopsy:\n  no_change_answer_max_chars: 25\n');
    process.env.ELANOUS_RUNTIME_ROOT = root;
    const answer = withImplementAbort(result, 'implement-abort=no-diff EXTRA-DETAIL-TRUNCATED', 'TEST');
    expect(answer.reply).toBe('\nimplement-abort=no-diff E\nCHILD_RESULT TEST pr=none implement-abort=no-diff');
    rmSync(join(dir, 'fleet-conductor.yaml'));
    expect(() => withImplementAbort(result, 'implement-abort=no-diff details', 'TEST')).toThrow();
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_RUNTIME_ROOT; else process.env.ELANOUS_RUNTIME_ROOT = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a step that stopped with no change keeps the words it gave, also beside the no-change receipt', () => {
  const stopped = { state: 'blocked' as const, reason: 'terminal aborted (failed)', turns: 1, sessionId: 'run-test', reply: '' };
  const kept = (detail: string) => childHarnessIncompleteSummary(endAfterShip(withImplementAbort(stopped, detail, 'TEST'), { branch: null, head: null, line: 'nothing to ship', noChange: { goal: 'TEST', base: 'a'.repeat(40) } }));
  // the words of a real end of 31 December, with made-up names: the brain was not set up on that server
  const said = kept('failed node implement (agent): implement-abort=no-diff · aborted: [made-up] provider: made-up-route / made-up-brain · not configured');
  expect(said).toContain('last reply: [made-up] provider: made-up-route / made-up-brain · not configured');
  expect(said).not.toContain('no body answer');
  expect(said).toContain(`CAPSULE_NO_CHANGE TEST base=${'a'.repeat(40)}`);
  // the same without the node's name
  expect(kept('implement-abort=no-diff · aborted: the goal is already true on main')).toContain('last reply: the goal is already true on main');
  // a step that gave no words is still said to be silent
  expect(kept('implement-abort=no-diff')).toContain('no body answer');
  expect(kept('implement-abort=no-diff · aborted: no changes')).toContain('no body answer');
  expect(kept('failed node implement (agent): implement-abort=no-diff · aborted: ')).toContain('no body answer');
  // a line of the body itself still goes first
  const withBody = childHarnessIncompleteSummary(endAfterShip({ ...withImplementAbort(stopped, 'implement-abort=no-diff · aborted: the step\'s own words', 'TEST'), reply: `the body\'s own last line\n${withImplementAbort(stopped, 'implement-abort=no-diff · aborted: the step\'s own words', 'TEST').reply}` }, { branch: null, head: null, line: 'nothing to ship', noChange: { goal: 'TEST', base: 'a'.repeat(40) } }));
  expect(withBody).toContain("last reply: the body's own last line");
});
