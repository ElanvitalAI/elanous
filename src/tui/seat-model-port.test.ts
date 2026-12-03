import { afterEach, expect, test } from 'bun:test';
import { createSeatModelDriver, requestSeatModel, setSeatModelHandler } from './seat-model-port.js';

let unregister: (() => void) | undefined;
afterEach(() => { unregister?.(); unregister = undefined; });

test('seat model port refuses when no live TUI registered', async () => {
  expect(await requestSeatModel({ requestId: 'req', provider: 'openrouter' })).toBe('no-tui');
});

test('seat model port delivers the requested selection and unregisters only its own handler', async () => {
  const calls: unknown[] = [];
  const first = setSeatModelHandler(async (request) => { calls.push(request); return 'applied-next-turn'; });
  const second = setSeatModelHandler(async () => 'missing-session');
  first();
  expect(await requestSeatModel({ requestId: 'req', provider: 'openrouter', model: 'mock-model-a' })).toBe('missing-session');
  second();
  expect(await requestSeatModel({ requestId: 'req', provider: 'openrouter' })).toBe('no-tui');
  expect(calls).toEqual([]);
});

test('seat model port does not leak handler exceptions through the owner IPC loop', async () => {
  unregister = setSeatModelHandler(async () => { throw new Error('test'); });
  expect(await requestSeatModel({ requestId: 'req', provider: 'grok' })).toBe('failed');
});

test('seat model driver defers switches during an in-flight turn and applies the latest choice at turn boundary without restart', async () => {
  let busy = true;
  let active = 'grok/mock-initial';
  const applied: { id: string; choice: string; at: string }[] = [];
  const queued: string[] = [];
  const driver = createSeatModelDriver({
    busy: () => busy,
    apply: async (request, appliesAt) => {
      active = `${request.provider}/${request.model ?? request.provider}`;
      applied.push({ id: request.requestId, choice: active, at: appliesAt });
      return 'applied-next-turn';
    },
    onQueued: (request) => { queued.push(request.requestId); },
  });

  // In-flight turn must not mutate mid-turn; a second switch supersedes the pending choice.
  expect(await driver.request({ requestId: 'r1', provider: 'openrouter', model: 'mock-first' })).toBe('deferred-until-turn-boundary');
  expect(await driver.request({ requestId: 'r2', provider: 'openrouter', model: 'mock-latest' })).toBe('deferred-until-turn-boundary');
  expect(active).toBe('grok/mock-initial');
  expect(applied).toEqual([]);
  expect(queued).toEqual(['r1', 'r2']);
  expect(await driver.turnEnded()).toBe('none'); // still busy

  // Turn boundary: applies the latest choice cleanly for the next turn.
  busy = false;
  expect(await driver.turnEnded()).toBe('applied-next-turn');
  expect(active).toBe('openrouter/mock-latest');
  expect(applied).toEqual([{ id: 'r2', choice: 'openrouter/mock-latest', at: 'turn-boundary' }]);
  expect(await driver.turnEnded()).toBe('none'); // already drained

  // Idle tab applies immediately for the next turn.
  expect(await driver.request({ requestId: 'r3', provider: 'grok', model: 'mock-idle' })).toBe('applied-next-turn');
  expect(active).toBe('grok/mock-idle');
  expect(applied[1]).toEqual({ id: 'r3', choice: 'grok/mock-idle', at: 'next-turn' });

  // Failed turn-boundary apply returns its explicit failure reason instead of silent false.
  let failBusy = true;
  const failing = createSeatModelDriver({ busy: () => failBusy, apply: async () => 'missing-session' });
  expect(await failing.request({ requestId: 'r4', provider: 'grok' })).toBe('deferred-until-turn-boundary');
  failBusy = false;
  expect(await failing.turnEnded()).toBe('missing-session');
});
