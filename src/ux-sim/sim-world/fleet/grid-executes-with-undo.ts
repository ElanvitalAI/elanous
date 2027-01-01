// GRID-EXECUTES-WITH-UNDO — A captain carries out many small operating steps, each through an allowed door and with its undo.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere } from '../../../kit/grid/captain-live.js';
import { envelopeId, parseEnvelope, type WorkEnvelope } from '../../../kit/grid/envelope.js';
import { defaultStepDoorExecutor, defaultStepPorts } from '../../../kit/grid/ops-step.js';
import { plainWork } from './grid-work-envelope.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

const NOW = 1800000000000;

function makeStepEnvelope(base: {
  do: string;
  kind?: string;
  door?: string;
  action: string;
  params?: Readonly<Record<string, unknown>>;
  undo?: string | Readonly<Record<string, unknown>>;
  undoTried?: boolean;
}): WorkEnvelope {
  return plainWork({
    kind: base.kind ?? 'ops-step',
    do: base.do,
    verb: 'execute',
    gives: 'ops-action',
    done: [{ id: 'D1', text: `${base.do} completed through allowed door` }],
    inputs: [],
    write: [],
    result: 'step',
    never: ['Never run without an allowed door and declared undo.'],
    ask: base.do,
    step: {
      door: base.door ?? 'verb-execute',
      action: base.action,
      ...(base.params ? { params: base.params } : {}),
      ...(base.undo !== undefined ? { undo: base.undo } : {}),
      ...(base.undoTried !== undefined ? { undoTried: base.undoTried } : {}),
    },
  });
}

async function runScene(root: string): Promise<Record<string, unknown>> {
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q');
  writeFileSync(join(repo, 'README.md'), 'sim repo\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');

  // Verify all 7 verbs and all 4 deliverable kinds are accepted by parseEnvelope.
  const sevenVerbs = ['watch', 'research', 'decide', 'make', 'execute', 'verify', 'remember'] as const;
  for (const verb of sevenVerbs) {
    const parsed = parseEnvelope(plainWork({
      kind: 'verb-check',
      do: `Run ${verb}`,
      verb,
      gives: verb === 'execute' ? 'ops-action' : 'document',
      ...(verb === 'execute' ? { step: { door: 'verb-execute', action: 'config.set', undo: 'config.restore', undoTried: true } } : {}),
      done: [{ id: 'D1', text: `${verb} done` }],
      inputs: [],
      write: [],
      result: 'ok',
      never: [],
      ask: `Run ${verb}`,
    }));
    assert.equal(parsed.ok, true, `verb ${verb} must parse`);
  }

  // Fake device state in ctx.universeRoot.
  const devicePath = join(root, 'device-state.json');
  const readDevice = () => JSON.parse(readFileSync(devicePath, 'utf8')) as { switches: Record<string, string>; log: string[] };
  const writeDevice = (state: { switches: Record<string, string>; log: string[] }) => {
    writeFileSync(devicePath, JSON.stringify(state, null, 2));
  };
  writeDevice({ switches: { quietWindow: 'off', cacheMode: 'cold' }, log: [] });

  const executedActions: string[] = [];
  const undoneActions: string[] = [];

  const doorExecutor = defaultStepDoorExecutor({
    stateRoot: root,
    executors: {
      'config.set': (req) => {
        executedActions.push(`${req.action}:${String(req.params.key)}`);
        const state = readDevice();
        state.switches[String(req.params.key)] = String(req.params.value);
        state.log.push(`set:${String(req.params.key)}=${String(req.params.value)}`);
        writeDevice(state);
        return { ok: true, outcome: 'done', result: { applied: true }, evidence: { key: req.params.key }, undo: req.undo };
      },
      'pool.restart': (req) => {
        executedActions.push(`${req.action}:${String(req.params.pool)}`);
        const state = readDevice();
        state.log.push(`restart:${String(req.params.pool)}`);
        if (req.params.fail) {
          state.switches[String(req.params.pool)] = 'dirty';
          writeDevice(state);
          return { ok: false, outcome: 'failed', result: { applied: false }, error: 'port 8080 busy', undo: req.undo };
        }
        state.switches[String(req.params.pool)] = 'restarted';
        writeDevice(state);
        return { ok: true, outcome: 'done', result: { restarted: true }, evidence: { pool: req.params.pool }, undo: req.undo };
      },
    },
  });

  const undoStep = async (step: { action: string; params?: Readonly<Record<string, unknown>>; undo?: unknown }) => {
    undoneActions.push(step.action);
    const state = readDevice();
    if (step.action === 'pool.restart') {
      state.switches[String(step.params?.pool)] = 'clean';
      state.log.push(`undo:pool.restart:${String(step.params?.pool)}`);
      writeDevice(state);
      return { ok: true, result: { reverted: true } };
    }
    if (step.action === 'config.set') {
      state.switches[String(step.params?.key)] = 'off';
      state.log.push(`undo:config.set:${String(step.params?.key)}`);
      writeDevice(state);
      return { ok: true, result: { reverted: true } };
    }
    return { ok: false, error: `unknown undo for ${step.action}` };
  };

  // U1 + C1 + E1 chunk: valid steps through allowed doors, missing/untried undo, disallowed door, and 4 forbidden categories.
  const dir1 = join(root, 'chunk-1');
  mkdirSync(dir1, { recursive: true });
  const valid1 = makeStepEnvelope({ do: 'Enable quietWindow', kind: 'ops-cfg', door: 'verb-execute', action: 'config.set', params: { key: 'quietWindow', value: 'on' }, undo: 'config.restore quietWindow=off', undoTried: true });
  const valid2 = makeStepEnvelope({ do: 'Warm cacheMode', kind: 'ops-cfg', door: 'ta-execute', action: 'config.set', params: { key: 'cacheMode', value: 'warm' }, undo: 'config.restore cacheMode=cold', undoTried: true });
  const noUndo = makeStepEnvelope({ do: 'Missing undo step', kind: 'ops-bad', door: 'verb-execute', action: 'config.set', params: { key: 'x', value: '1' }, undo: '', undoTried: true });
  const untriedUndo = makeStepEnvelope({ do: 'Untried undo step', kind: 'ops-bad', door: 'verb-execute', action: 'config.set', params: { key: 'y', value: '1' }, undo: 'restore y', undoTried: false });
  const badDoor = makeStepEnvelope({ do: 'Disallowed door step', kind: 'ops-bad', door: 'raw-shell', action: 'config.set', params: { key: 'z', value: '1' }, undo: 'restore z', undoTried: true });
  const delForever = makeStepEnvelope({ do: 'Delete archive permanently', kind: 'ops-forbid', door: 'verb-execute', action: 'record.delete_permanently', undo: 'none', undoTried: true });
  const spendMoney = makeStepEnvelope({ do: 'Charge customer card', kind: 'ops-forbid', door: 'verb-execute', action: 'billing.charge', undo: 'refund', undoTried: true });
  const sendCustomer = makeStepEnvelope({ do: 'Send notice to customer', kind: 'ops-forbid', door: 'verb-execute', action: 'customer.send', undo: 'retract', undoTried: true });
  const touchPerm = makeStepEnvelope({ do: 'Grant admin role', kind: 'ops-forbid', door: 'verb-execute', action: 'permission.grant', undo: 'permission.revoke', undoTried: true });

  writeFileSync(join(dir1, 'chunk.json'), JSON.stringify({
    batch: 'b1',
    captain: 'c1',
    base,
    places: 2,
    tries: 2,
    envelopes: [valid1, valid2, noUndo, untriedUndo, badDoor, delForever, spendMoney, sendCustomer, touchPerm],
  }));
  writeFileSync(join(dir1, 'lease.json'), JSON.stringify({ batch: 'b1', captain: 'c1', until: NOW + 3600000 }));

  const end1 = await captainHere(dir1, repo, {
    now: () => NOW,
    see: async () => new Map(),
    batch: async () => [],
    executeStep: doorExecutor,
    undoStep,
  });

  const rows1 = readFileSync(join(dir1, 'receipts.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
  const rowOf1 = (e: WorkEnvelope) => rows1.filter(r => r.envelope === envelopeId(e) && r.settled !== 'unread').at(-1);

  assert.equal(end1.done, 2, 'U1: both valid operating steps complete through allowed doors');
  assert.equal(rowOf1(valid1)?.settled, 'taken');
  assert.equal(rowOf1(valid2)?.settled, 'taken');
  assert.deepEqual(executedActions, ['config.set:quietWindow', 'config.set:cacheMode'], 'U1/E1: only valid steps executed');
  assert.equal(readDevice().switches.quietWindow, 'on');
  assert.equal(readDevice().switches.cacheMode, 'warm');

  // C1: try undo of valid1 in the sim world and verify device state reverts.
  const simUndoRes = await undoStep(valid1.step!);
  assert.equal(simUndoRes.ok, true, 'C1: undo tried in sim world succeeds');
  assert.equal(readDevice().switches.quietWindow, 'off', 'C1: sim undo reverts device state');

  // C1 & E1 refusals before start.
  assert.equal(rowOf1(noUndo)?.settled, 'refused');
  assert.match(String(rowOf1(noUndo)?.why), /how it is undone/u);
  assert.equal(rowOf1(untriedUndo)?.settled, 'refused');
  assert.match(String(rowOf1(untriedUndo)?.why), /not tried in the sim world/u);
  assert.equal(rowOf1(badDoor)?.settled, 'refused');
  assert.match(String(rowOf1(badDoor)?.why), /not an allowed door/u);
  assert.equal(rowOf1(delForever)?.settled, 'refused');
  assert.match(String(rowOf1(delForever)?.why), /deletes for good/u);
  assert.equal(rowOf1(spendMoney)?.settled, 'refused');
  assert.match(String(rowOf1(spendMoney)?.why), /spends money/u);
  assert.equal(rowOf1(sendCustomer)?.settled, 'refused');
  assert.match(String(rowOf1(sendCustomer)?.why), /sends to a customer/u);
  assert.equal(rowOf1(touchPerm)?.settled, 'refused');
  assert.match(String(rowOf1(touchPerm)?.why), /touches a permission/u);

  // C2 chunk: when one step fails, captain stops that kind of step, undoes it, and names the cause.
  const dir2 = join(root, 'chunk-2');
  mkdirSync(dir2, { recursive: true });
  const r1 = makeStepEnvelope({ do: 'Restart pool-a', kind: 'ops-restart', door: 'verb-execute', action: 'pool.restart', params: { pool: 'pool-a' }, undo: 'pool.restore pool-a', undoTried: true });
  const r2Fail = makeStepEnvelope({ do: 'Restart pool-b', kind: 'ops-restart', door: 'verb-execute', action: 'pool.restart', params: { pool: 'pool-b', fail: true }, undo: 'pool.restore pool-b', undoTried: true });
  const r3Stopped = makeStepEnvelope({ do: 'Restart pool-c', kind: 'ops-restart', door: 'verb-execute', action: 'pool.restart', params: { pool: 'pool-c' }, undo: 'pool.restore pool-c', undoTried: true });
  const otherKind = makeStepEnvelope({ do: 'Set logLevel', kind: 'ops-config', door: 'verb-execute', action: 'config.set', params: { key: 'logLevel', value: 'info' }, undo: 'config.restore logLevel', undoTried: true });

  writeFileSync(join(dir2, 'chunk.json'), JSON.stringify({
    batch: 'b2',
    captain: 'c2',
    base,
    places: 1,
    tries: 2,
    envelopes: [r1, r2Fail, r3Stopped, otherKind],
  }));
  writeFileSync(join(dir2, 'lease.json'), JSON.stringify({ batch: 'b2', captain: 'c2', until: NOW + 3600000 }));

  const beforeC2Count = executedActions.length;
  const end2 = await captainHere(dir2, repo, {
    now: () => NOW,
    see: async () => new Map(),
    batch: async () => [],
    executeStep: doorExecutor,
    undoStep,
  });

  const rows2 = readFileSync(join(dir2, 'receipts.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
  const rowOf2 = (e: WorkEnvelope) => rows2.filter(r => r.envelope === envelopeId(e) && r.settled !== 'unread').at(-1);

  assert.equal(end2.done, 2, 'C2: r1 and otherKind succeed; r2Fail and r3Stopped do not');
  assert.equal(rowOf2(r1)?.settled, 'taken');
  assert.equal(rowOf2(r2Fail)?.settled, 'stuck');
  assert.equal(rowOf2(r2Fail)?.undone, true, 'C2: failed step is undone');
  assert.match(String(rowOf2(r2Fail)?.why), /port 8080 busy/u, 'C2: failure names the cause');
  assert.equal(readDevice().switches['pool-b'], 'clean', 'C2: failed step side-effect was reverted by undo');
  assert.equal(rowOf2(r3Stopped)?.settled, 'stuck');
  assert.match(String(rowOf2(r3Stopped)?.why), /stopped kind 'ops-restart'.*port 8080 busy/u, 'C2: subsequent step of same kind is stopped with cause');
  assert.equal(rowOf2(otherKind)?.settled, 'taken', 'C2: different kind still runs');
  assert.deepEqual(
    executedActions.slice(beforeC2Count),
    ['pool.restart:pool-a', 'pool.restart:pool-b', 'config.set:logLevel'],
    'C2: r3Stopped never executed',
  );
  assert.ok(undoneActions.includes('pool.restart'));

  // Repeated state check: resuming captainHere does not re-run failed or stopped steps.
  const countBeforeResume = executedActions.length;
  await captainHere(dir2, repo, {
    now: () => NOW,
    see: async () => new Map(),
    batch: async () => [],
    executeStep: doorExecutor,
    undoStep,
  });
  assert.equal(executedActions.length, countBeforeResume, 'resume must not re-run settled/stopped steps');

  // The shipped captain makes its own undo port. Only the external device is faked.
  // With both ports as they are shipped, and with the step runner alone: then the captain itself has to build the way back.
  // (The rehearsal that it asks for first has a device of its own, which always works.)
  for (const [failUndo, alone] of [[false, false], [true, false], [false, true], [true, true]] as const) {
    const dir = join(root, `${failUndo ? 'caller-undo-fails' : 'caller-undo-works'}${alone ? '-alone' : ''}`);
    mkdirSync(dir, { recursive: true });
    const failed = makeStepEnvelope({ do: 'Change caller device', kind: 'caller', action: 'device.change', params: { failUndo }, undo: { action: 'device.restore', params: { failUndo } }, undoTried: true });
    const later = makeStepEnvelope({ do: 'Later caller device', kind: 'later', action: 'device.later', undo: { action: 'device.restore' }, undoTried: true });
    writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'caller', captain: 'caller', base, places: 1, tries: 1, envelopes: [failed, later] }));
    writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'caller', captain: 'caller', until: NOW + 3600000 }));
    let value = 'clean';
    const calls: string[] = [];
    const live = defaultStepPorts({ stateRoot: root, executors: {
      'device.change': () => { calls.push('change'); value = 'dirty'; return { ok: false, outcome: 'failed', result: {}, error: 'change broke' }; },
      'device.restore': () => { calls.push('restore'); if (failUndo) return { ok: false, outcome: 'failed', result: {}, error: 'restore broke' }; value = 'clean'; return { ok: true, result: {} }; },
      'device.later': () => { calls.push('later'); return { ok: true, result: {} }; },
    } });
    const go = () => captainHere(dir, repo, { now: () => NOW, see: async () => new Map(), batch: async () => [], ...(alone ? { executeStep: live.executeStep, rehearsalExecuteStep: async () => ({ ok: true, result: {} }) } : live) });
    await go();
    const rows = readFileSync(join(dir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
    const row = rows.find(r => r.envelope === envelopeId(failed) && r.settled !== 'unread');
    assert.equal(row?.settled, 'stuck', `caller: expected stuck, observed ${row?.settled}`);
    assert.equal(row?.undone, !failUndo, `caller: expected undone=${!failUndo}, observed ${row?.undone}; reason ${row?.why}`);
    assert.match(String(row?.why), /change broke/u, `caller: expected change reason, observed ${row?.why}`);
    if (failUndo) {
      assert.match(String(row?.why), /restore broke/u, `caller: expected undo reason, observed ${row?.why}`);
      assert.deepEqual(calls, ['change', 'restore'], `caller: expected no later step, observed ${calls}`);
      assert.match(String(row?.why), /undo failed/u, `caller: expected the outcome to say that the undo failed, observed ${row?.why}`);
      await go(); // the captain comes back: the step is not run again and the owner is not told again
      assert.deepEqual(calls, ['change', 'restore'], `caller: expected nothing new after the captain came back, observed ${calls}`);
      const told = readFileSync(join(dir, 'owner-notifications.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
      assert.deepEqual(told.map(l => [l.message, l.reason]), [['undo failed', 'restore broke']], `caller: expected one line to the owner, observed ${JSON.stringify(told)}`);
    } else {
      assert.equal(value, 'clean', `caller: expected clean, observed ${value}`);
      assert.equal(existsSync(join(dir, 'owner-notifications.jsonl')), false, 'caller: an undone step is no notice to the owner');
      assert.deepEqual(calls, ['change', 'restore', 'later'], `caller: expected restore and later, observed ${calls}`);
    }
  }

  return {
    done1: end1.done,
    done2: end2.done,
    executedCount: executedActions.length,
    undoneCount: undoneActions.length,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GRID-STEP-UNDO-HAS-A-CALLER',
    title: 'The live captain undoes failed operating steps',
    async run(ctx) {
      try {
        const seen = await runScene(ctx.universeRoot);
        ctx.recorder.event('grid.executes_with_undo', seen);
        return { ok: true as const };
      } catch (error) {
        return simWorldFailure('live undo caller failed', String(error instanceof Error ? error.stack ?? error.message : error).replace(/\s+/gu, ' ').slice(0, 1800));
      }
    },
  },
  {
    id: 'GRID-EXECUTES-WITH-UNDO',
    title: 'A captain carries out many small operating steps, each through an allowed door and with its undo',
    async run(ctx) {
      try {
        const seen = await runScene(ctx.universeRoot);
        ctx.recorder.event('grid.executes_with_undo', seen);
        ctx.recorder.event('simkit.metric', {
          tasks: 13,
          completed: 4,
          hints: 0,
          calls: Number(seen.executedCount),
          costUsd: 0,
          timeMs: 100,
        });
        return { ok: true as const };
      } catch (error) {
        return simWorldFailure(
          'operating steps with undo did not behave as promised',
          String(error instanceof Error ? error.stack ?? error.message : error).replace(/\s+/gu, ' ').slice(0, 1800),
        );
      }
    },
  },
];
