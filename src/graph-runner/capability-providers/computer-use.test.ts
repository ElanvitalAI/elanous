import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import schema from '../../../test/fixtures/freefall-protocol.v1.json';
import { BUILTIN_CAPABILITIES } from '../../graph-v2/vocab-registry.js';
import { fakeBrain, stalledClose, startsAfterCleanup } from '../../ux-sim/sim-world/graph/rtcu-capability-adapter.js';
import { createComputerUseProvider, type ComputerUseHost } from './computer-use.js';

test('graph v2 accepts computer-use as a builtin capability', () => {
  expect(BUILTIN_CAPABILITIES.has('computer-use')).toBe(true);
});

const validate = new Ajv2020({ strict: false }).compile(schema);
const invoke = (host?: ComputerUseHost, extra = {}) => createComputerUseProvider(host)({
  graphId: 'fixture', nodeId: 'plan', runId: 'run', outputs: {},
  input: { goal: 'Preview', target_app: 'FixtureApp', irreversible: ['submit'], ...extra },
});

test('dry-run forces app-only capture and confirmations, routes both models through host and hashes the frame', async () => {
  const { host, calls } = fakeBrain();
  const result = await invoke(host, { confirmations: false });
  expect(result).toMatchObject({ outcome: 'done', evidence: {
    lines: ['click 12 34'], confirmations: true, confirmationsOverridden: true, mode: 'dry-run',
    frameHashes: ['ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    stopReason: 'task completed',
  } });
  expect(calls).toEqual([
    { name: 'bind', args: { type: 'session.create', data: { mode: 'dry-run', modes: ['dry-run'],
      capture: 'app', target_app: 'FixtureApp', confirmations: true, drive_consent: false } } },
    { name: 'freefall_set_mode', args: { mode: 'dry-run' } },
    { name: 'freefall_observe', args: {} },
    { name: 'freefall_run_task', args: { mode: 'dry-run', provider: 'openai-compatible:fixture',
      decider: 'openai-compatible:fixture', text: '{"goal":"Preview","target_app":"FixtureApp","irreversible":["submit"]}' } },
    { name: 'freefall_task_status', args: { id: 7 } },
  ]);
  expect(JSON.stringify(result)).not.toContain(host.gateway.key);
});

for (const mode of ['drive', 'background', 'guide', null]) {
  test('rejects mode ' + mode + ' before session creation', async () => {
    const { host, calls } = fakeBrain();
    expect(await invoke(host, { mode })).toMatchObject({ outcome: 'rejected',
      evidence: { stopReason: expect.stringContaining('execution modes open after RTCU-NATIVE-SCREEN-LEDGER') } });
    expect(calls).toEqual([]);
  });
}

test('execution modes consult the screen ledger gate and stay closed without one', async () => {
  const { host, calls } = fakeBrain();
  const parts = { supervisor: {}, inputEngine: {} };
  const missing = await invoke({ ...host, ...parts }, { mode: 'drive' });
  expect(missing).toMatchObject({ outcome: 'rejected',
    evidence: { stopReason: expect.stringContaining('screen ledger not writable') } });
  const stopped = await invoke({ ...host, ...parts, screenLedger: { canWrite: () => false } }, { mode: 'background' });
  expect(stopped).toMatchObject({ evidence: { stopReason: expect.stringContaining('screen ledger not writable') } });
  const ready = await invoke({ ...host, ...parts, screenLedger: { canWrite: () => true } }, { mode: 'drive' });
  expect(ready).toMatchObject({ outcome: 'rejected',
    evidence: { stopReason: 'native execution unavailable' } });
  expect(calls).toEqual([]);
});

test('rejects provider overrides, empty target and subscription routes', async () => {
  const { host, calls } = fakeBrain();
  for (const input of [{ provider: 'chatgpt:fixture' }, { decider: 'other' }, { target_app: ' ' }])
    expect((await invoke(host, input)).outcome).toBe('rejected');
  host.gateway.model = 'chatgpt:fixture';
  expect((await invoke(host)).outcome).toBe('rejected');
  expect(calls).toEqual([]);
});

test('missing gateway key returns needs-human without starting MCP', async () => {
  const { host, calls } = fakeBrain();
  host.gateway.key = '';
  expect((await invoke(host)).outcome).toBe('needs-human');
  expect((await invoke()).outcome).toBe('needs-human');
  expect(calls).toEqual([]);
});

test('revision, protocol, brain, app and confirmation mismatch all block startup', async () => {
  const wrongBrain = fakeBrain();
  wrongBrain.session.created.data.brain = 'freefall/other';
  expect((await invoke(wrongBrain.host)).outcome).toBe('rejected');
  for (const change of [{ revision: 'other' }, { protocolVersion: 2 }, { targetApp: 'Other' },
    { confirmations: false }, { capture: 'screen' }, { created: { type: 'session.created' } }]) {
    const { host, session, calls } = fakeBrain();
    Object.assign(session, change);
    expect((await invoke(host)).outcome).toBe('rejected');
    expect(calls.map(c => c.name)).toEqual(['bind']);
  }
});

test('pinned v1 accepts both directions and rejects unknown envelope, session and command fields', async () => {
  const bytes = readFileSync(new URL('../../../test/fixtures/freefall-protocol.v1.json', import.meta.url));
  expect(createHash('sha256').update(bytes).digest('hex')).toBe('fc8654708b4068b83f67a9e16a26f87ad7b27dff9b1397245e5d630d143ff10e');
  const { host, calls, session } = fakeBrain();
  await invoke(host);
  const [plan] = await session.commands();
  for (const message of [calls[0].args, session.created, plan]) {
    expect(validate(message)).toBe(true);
    expect(validate({ ...message, extra: true })).toBe(false);
    expect(validate({ ...message, data: { ...message.data as object, extra: true } })).toBe(false);
  }
  Object.assign(plan.data.cmds[0], { extra: true });
  session.commands = async () => [plan];
  expect((await invoke(host)).outcome).toBe('failed');
});

test('never accepts cross-session or executing commands', async () => {
  const { host, session } = fakeBrain();
  const [plan] = await session.commands();
  session.commands = async () => [plan];
  plan.session = 'other';
  expect((await invoke(host)).outcome).toBe('failed');
  plan.session = 's';
  plan.data.cmds[0].mode = 'drive';
  expect((await invoke(host)).outcome).toBe('rejected');
});

test('connection failure is bounded, masks errors and stops without resubmitting', async () => {
  const { host, calls } = fakeBrain();
  const client = host.transport!();
  host.transport = () => ({ ...client, async callTool(name, args) {
    if (name === 'freefall_task_status') throw new Error(host.gateway.key);
    return client.callTool(name, args);
  } });
  const result = await invoke(host);
  expect(result.outcome).toBe('failed');
  expect(JSON.stringify(result)).not.toContain(host.gateway.key);
  expect(calls.map(c => c.name)).toEqual(['bind', 'freefall_set_mode', 'freefall_observe', 'freefall_run_task', 'freefall_stop']);
});

test('abort interrupts an unresponsive status call and sends stop before disposal', async () => {
  const { host, calls } = fakeBrain();
  const controller = new AbortController();
  const client = host.transport!();
  host.transport = () => ({ ...client, async callTool(name, args) {
    if (name === 'freefall_task_status') {
      controller.abort();
      return new Promise<never>(() => {});
    }
    return client.callTool(name, args);
  }, async dispose() { calls.push({ name: 'dispose', args: {} }); } });
  const result = await createComputerUseProvider(host)({ graphId: 'fixture', nodeId: 'plan', runId: 'run',
    outputs: {}, signal: controller.signal, input: { goal: 'Preview', target_app: 'FixtureApp' } });
  expect(result.outcome).toBe('failed');
  expect(calls.slice(-2).map(c => c.name)).toEqual(['freefall_stop', 'dispose']);
});

test('command evidence redacts gateway credentials', async () => {
  const { host, session } = fakeBrain();
  const [plan] = await session.commands();
  plan.data.cmds[0].line = 'type ' + host.gateway.key;
  session.commands = async () => [plan];
  expect((await invoke(host)).evidence?.lines).toEqual(['type [redacted]']);
});

test('a wrong mode acknowledgement blocks observe and task creation', async () => {
  const { host, calls } = fakeBrain();
  const client = host.transport!();
  host.transport = () => ({ ...client, async callTool(name, args) {
    await client.callTool(name, args);
    return { structuredContent: { mode: 'drive' } };
  } });
  expect((await invoke(host)).outcome).toBe('rejected');
  expect(calls.map(c => c.name)).toEqual(['bind', 'freefall_set_mode']);
});

test('polls an active task without starting another one', async () => {
  const { host, calls } = fakeBrain();
  const client = host.transport!();
  let active = true;
  host.transport = () => ({ ...client, async callTool(name, args) {
    const result = await client.callTool(name, args);
    if (name === 'freefall_task_status' && active) {
      active = false;
      return { structuredContent: { task_id: 7, state: 'active' } };
    }
    return result;
  } });
  expect((await invoke(host)).outcome).toBe('done');
  expect(calls.slice(-3).map(c => c.name)).toEqual(['freefall_run_task', 'freefall_task_status', 'freefall_task_status']);
});

test('aborted run returns only after two virtual seconds and ordered cleanup', async () => {
  const { host, session } = fakeBrain();
  const controller = new AbortController();
  const client = host.transport!();
  const trace: string[] = [];
  let now = 0;
  let closedAt = NaN;
  host.transport = () => ({ ...client, async callTool(name, args) {
    if (name === 'freefall_task_status') {
      controller.abort();
      return new Promise<never>(() => {});
    }
    if (name === 'freefall_stop') {
      await new Promise<void>(resolve => setImmediate(resolve));
      now += 2000;
      trace.push('stop');
    }
    return client.callTool(name, args);
  }, async dispose() { trace.push('dispose'); } });
  session.close = async () => { closedAt = now; trace.push('close'); };
  const result = await createComputerUseProvider(host)({ graphId: 'fixture', nodeId: 'plan', runId: 'run',
    outputs: {}, signal: controller.signal, input: { goal: 'Preview', target_app: 'FixtureApp' } });
  expect(now).toBe(2000);
  expect(startsAfterCleanup(closedAt, now - 1)).toBe(false);
  expect(startsAfterCleanup(closedAt, now)).toBe(true);
  expect(trace).toEqual(['stop', 'dispose', 'close']);
  expect(result).toMatchObject({ outcome: 'failed', evidence: { stopReason: 'cancelled or timed out' } });
});

test('cleanup errors downgrade done and never disclose the exception', async () => {
  const { host, session } = fakeBrain();
  const client = host.transport!();
  host.transport = () => ({ ...client, dispose() { throw new Error(host.gateway.key); } });
  session.close = async () => { throw new Error(host.gateway.key); };
  const result = await invoke(host);
  expect(result).toMatchObject({ outcome: 'failed', result: { outcome: 'failed' },
    evidence: { stopReason: '정리 미완', lines: ['click 12 34', 'cleanup: dispose error', 'cleanup: close error'] } });
  expect(JSON.stringify(result)).not.toContain(host.gateway.key);
});

test('synthetic v1 text event rejects unknown data fields', () => {
  const event = { type: 'input.text.append', id: 'input', session: 's', ts: 1, data: { text: 'Preview' } };
  expect(validate(event)).toBe(true);
  expect(validate({ ...event, data: { ...event.data, unexpected: true } })).toBe(false);
});

test('an unresponsive close returns at the cleanup deadline with timeout evidence', async () => {
  expect(await invoke(stalledClose())).toMatchObject({ outcome: 'failed', evidence: {
    stopReason: '정리 미완', lines: ['click 12 34', 'cleanup: close timeout'],
  } });
});

test('stop failure is recorded without replacing the original failure or skipping cleanup', async () => {
  const { host, session } = fakeBrain();
  const client = host.transport!();
  const trace: string[] = [];
  host.transport = () => ({ ...client, async callTool(name, args) {
    if (name === 'freefall_task_status') throw new Error('offline');
    if (name === 'freefall_stop') return { isError: true };
    return client.callTool(name, args);
  }, async dispose() { trace.push('dispose'); } });
  session.close = async () => { trace.push('close'); };
  expect(await invoke(host)).toMatchObject({ outcome: 'failed', evidence: {
    // The plan line was judged and admitted while the task ran; the status failure came after it.
    stopReason: 'Freefall unavailable', lines: ['click 12 34', 'cleanup: stop error'],
  } });
  expect(trace).toEqual(['dispose', 'close']);
});

test('admitted commands reach the executor one by one; a session without an executor is refused', async () => {
  const ok = fakeBrain();
  expect((await invoke(ok.host)).outcome).toBe('done');
  expect(ok.executed).toEqual(['click 12 34']);
  const missing = fakeBrain();
  Object.assign(missing.session, { execute: undefined });
  expect(await invoke(missing.host)).toMatchObject({ outcome: 'rejected', evidence: { stopReason: 'unsafe session binding' } });
  const refused = fakeBrain();
  refused.session.execute = async () => ({ ok: false });
  expect(await invoke(refused.host)).toMatchObject({ outcome: 'failed', evidence: { stopReason: 'command failed' } });
});

test('parallel standard nodes in one graph run both execute', async () => {
  const { host, executed } = fakeBrain();
  const provider = createComputerUseProvider(host);
  const results = await Promise.all(['left', 'right'].map(nodeId => provider({
    graphId: 'fixture', nodeId, runId: 'parallel', outputs: {},
    input: { goal: 'Preview', target_app: 'FixtureApp', irreversible: ['submit'] },
  })));
  expect(results.map(result => result.outcome)).toEqual(['done', 'done']);
  expect(executed).toEqual(['click 12 34', 'click 12 34']);
});
