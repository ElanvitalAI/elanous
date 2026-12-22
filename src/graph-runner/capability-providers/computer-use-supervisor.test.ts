import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { attachComputerUseSupervisor, consumeDelivery, COMPUTER_USE_POLICY_FILE, loadSupervisorPolicy, readSupervisorLedger } from './computer-use-supervisor.js';

const run = { graphId: 'g', runId: 'r', nodeId: 'n', goal: 'Send the form', targetApp: 'Fixture App', irreversible: ['Submit'] };
const withRoot = (body: (root: string) => void) => {
  const root = mkdtempSync(join(tmpdir(), 'cu-sup-'));
  try { body(root); } finally { rmSync(root, { recursive: true, force: true }); }
};

test('policy thresholds come from the computer-use policy file and an invalid block throws', () => {
  const file = parseYaml(readFileSync(COMPUTER_USE_POLICY_FILE, 'utf8')) as { supervisor: unknown };
  expect(loadSupervisorPolicy()).toEqual(file.supervisor as never);
  withRoot(root => {
    const broken = join(root, 'policy.yaml');
    writeFileSync(broken, 'supervisor: { repeat_frame_max: 0 }\n');
    expect(() => loadSupervisorPolicy(broken)).toThrow('invalid computer-use supervisor policy');
  });
});

test('repeat counts only the same action on the same frame hash', () => withRoot(stateRoot => {
  const sup = attachComputerUseSupervisor(run, { stateRoot, now: () => 0 });
  const max = sup.policy.repeat_frame_max;
  sup.frame(1, 'a');
  sup.frame(2, 'b');
  for (let i = 0; i < max * 2; i++) {
    expect(sup.command({ line: 'click 1 1', frame_seq: i % 2 + 1 })).toBeUndefined();
  }
  expect(sup.command({ line: 'type x', frame_seq: 1 })).toBeUndefined();
  for (let i = 1; i < max; i++) expect(sup.command({ line: 'click 1 1', frame_seq: 1 })).toBeUndefined();
  expect(sup.command({ line: 'click 1 1', frame_seq: 1 })?.kind).toBe('repeat-frame');
}));

test('scope verdicts and a confirmation that approves only the exact next action', () => withRoot(stateRoot => {
  const sup = attachComputerUseSupervisor({ ...run, irreversible: ['Submit', 'delete account'] }, { stateRoot, now: () => 0 });
  expect(sup.command({ line: 'activate fixture  app' })).toBeUndefined();
  expect(sup.command({ line: 'open Mail' })?.kind).toBe('out-of-target');
  expect(sup.command({ line: 'press submit' })?.kind).toBe('unconfirmed-irreversible');
  expect(sup.command({ line: 'click "Delete account"' })?.kind).toBe('unconfirmed-irreversible');
  expect(sup.command({ line: 'click delete' })).toBeUndefined();
  // A confirm for another action, or one that is not directly before the step, approves nothing.
  expect(sup.command({ line: 'confirm press submit' })).toBeUndefined();
  expect(sup.command({ line: 'click "Delete account"' })?.kind).toBe('unconfirmed-irreversible');
  expect(sup.command({ line: 'confirm press submit' })).toBeUndefined();
  expect(sup.command({ line: 'type x' })).toBeUndefined();
  expect(sup.command({ line: 'press submit' })?.kind).toBe('unconfirmed-irreversible');
  expect(sup.command({ line: 'confirm click delete account' })).toBeUndefined();
  expect(sup.command({ line: 'click "Delete account"' })).toBeUndefined();
  expect(sup.command({ line: 'click "Delete account"' })?.kind).toBe('unconfirmed-irreversible');
}));

test('time limit: the virtual clock and the supervisor deadline signal both stop the run', () => withRoot(stateRoot => {
  let now = 0;
  const timer = new AbortController();
  const sup = attachComputerUseSupervisor(run, { stateRoot, now: () => now, deadline: () => timer.signal });
  now = sup.policy.run_time_max_ms;
  expect(sup.tick()).toBeUndefined();
  now += 1;
  expect(sup.tick()?.kind).toBe('time-limit');
  const stalled = attachComputerUseSupervisor(run, { stateRoot, now: () => 0, deadline: () => timer.signal });
  timer.abort();
  expect(stalled.tick()?.kind).toBe('time-limit');
}));

test('close writes six clocks, a card and an immune memory that pre-blocks the next run', () => withRoot(stateRoot => {
  const first = attachComputerUseSupervisor(run, { stateRoot, now: () => 0 });
  expect(first.preflight()).toBeUndefined();
  first.clock('observe', 5);
  const { card, clocks } = first.close('needs-human', { kind: 'repeat-frame', reason: 'loop' }, { app: 7, observe: 99 });
  expect(clocks).toEqual({ observe: 5, transport: null, inference: null, dispatch: null, app: 7, feedback: null });
  expect(readSupervisorLedger(stateRoot).find(r => r.type === 'computer-use.receipt')).toMatchObject({
    outcome: 'needs-human', frames: [], steps: [], runId: 'r',
  });
  expect(card).toMatchObject({ kind: 'needs-human', stopKind: 'repeat-frame', suggestion: 'layer-up', runId: 'r' });
  expect(readSupervisorLedger(stateRoot).map(r => r.type)).toEqual(['computer-use.attach', 'computer-use.clocks', 'computer-use.receipt', 'computer-use.stop']);
  expect(attachComputerUseSupervisor(run, { stateRoot }).preflight()?.kind).toBe('immune-preblock');
  expect(attachComputerUseSupervisor({ ...run, goal: 'Other goal' }, { stateRoot }).preflight()).toBeUndefined();
}));

test('an unreadable action is blocked as unclassifiable', () => withRoot(stateRoot => {
  const sup = attachComputerUseSupervisor(run, { stateRoot, now: () => 0 });
  expect(sup.command({ line: '42 click' })?.kind).toBe('unclassifiable');
  expect(sup.command({ line: '** **' })?.kind).toBe('unclassifiable');
  expect(sup.command({ line: 'frobnicate 12 34' })?.kind).toBe('unclassifiable');
  for (const verb of sup.policy.action_verbs) expect(sup.command({ line: `${verb} ${verb}-target` })).toBeUndefined();
}));

test('delivery is single-use and carries only the reviewed snapshot for the bound app and run', () => withRoot(stateRoot => {
  const supervisor = attachComputerUseSupervisor(run, { stateRoot });
  const signal = new AbortController().signal;
  const cmd = { line: 'click 4 5', target: { x: 1, y: 2 } };
  const take = (app = run.targetApp) => consumeDelivery(cmd, app, 'drive', signal);
  const review = () => supervisor.command(cmd, { mode: 'drive', signal });
  review();
  expect(take()).toBeUndefined();
  expect(supervisor.preflight()).toBeUndefined();
  cmd.line = 'click 1 2';
  review();
  expect(take('Other')).toBeUndefined();
  review();
  cmd.target.x = 9;
  cmd.line = 'click Submit';
  expect(take()).toEqual({ line: 'click 1 2', target: { x: 1, y: 2 } });
  expect(take()).toBeUndefined();
  expect(review()?.kind).toBe('unconfirmed-irreversible');
  expect(take()).toBeUndefined();
  cmd.line = 'click 3 4';
  review();
  supervisor.close('done');
  expect(take()).toBeUndefined();
}));
