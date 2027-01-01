import { beforeEach, expect, test } from 'bun:test';
import type { FeatureResult } from '../../maturity/desktop-features.js';
import { resetStudioControlState, sayWhatHappened, withFeatureControl } from './feature-control.js';
import type { DaemonToolSurface } from './types.js';

beforeEach(() => {
  resetStudioControlState();
});

const weave = { feature: 'weave', label: 'Weave canvas' };
const said = (verb: string, result: object) => (sayWhatHappened(verb, result as FeatureResult) as { happened?: string }).happened;

test('the answer of a step says first what was done', () => {
  expect(said('close', { ok: true, ...weave, closed: 1, open: [] })).toContain('«Weave canvas» is closed now. It is not open any more.');
  expect(said('open', { ok: true, ...weave, open: [weave] })).toContain('is open now');
  expect(said('focus', { ok: true, ...weave, open: [weave] })).toContain('in front');
  const terminal = { feature: 'terminal', label: 'Terminal' };
  expect(said('close', { ok: true, ...terminal, closed: 2, open: [terminal, weave] })).toContain('«Terminal»: 2 closed now, 1 still open.');
  expect(said('close', { ok: true, feature: 'all', label: 'Everything that is open', closed: 0, open: [] })).toContain('Nothing was open to close');
  // Something was kept: the sentence never claims that all of it is closed.
  expect(said('close', { ok: true, feature: 'all', label: 'Everything that is open', closed: 2, kept: ['Atelier'], message: 'm', open: [] })).toStartWith('Closed, except what «message» names.');
  // … nor that nothing was open.
  expect(said('close', { ok: true, feature: 'all', label: 'Everything that is open', closed: 0, kept: ['Atelier'], message: 'm', open: [] })).toStartWith('Nothing was closed: «message» names what was left open.');
});

test('a step that did not happen and a look at what is open get no such sentence', () => {
  const no = { ok: false, code: 'failed', message: 'x' } as const;
  expect(sayWhatHappened('close', no)).toBe(no);
  expect(said('state', { ok: true, ...weave, open: [] })).toBeUndefined();
});

test('the sentence is in the answer the brain gets, also after the person agreed to a loss; after a no there is none', async () => {
  const surface = { specs: [], dispatch: async () => null } as unknown as DaemonToolSurface;
  const send = async (request: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (request.verb === 'list') return { ok: true, features: [{ id: 'weave', label: 'Weave canvas', verbs: ['close'] }] };
    return (request.args as { confirm?: boolean }).confirm ? { ok: true, ...weave, closed: 1, open: [] } : { ok: false, code: 'needs-confirm', message: 'm', label: 'Weave canvas', loss: 'unsaved' };
  };
  const close = async (answer: boolean) => JSON.stringify(await (await withFeatureControl(surface, async () => answer, { present: () => true, send }))
    .dispatch('feature_control', { verb: 'close', feature: 'weave' }, { signal: new AbortController().signal } as never));
  expect(await close(true)).toStartWith('{"happened":"«Weave canvas» is closed now.');
  expect(await close(false)).not.toContain('happened');
});

test('studio switch, take ownership, close, and one-time task offer with decline memory', async () => {
  const surface = { specs: [], dispatch: async () => null } as unknown as DaemonToolSurface;
  const sent: Array<Record<string, unknown>> = [];
  const send = async (request: Record<string, unknown>): Promise<Record<string, unknown>> => {
    sent.push(request);
    if (request.verb === 'list') return { ok: true, features: [{ id: 'atelier', label: 'Atelier', verbs: ['open', 'close', 'state'] }] };
    return { ok: true, feature: request.feature, open: [] };
  };
  let approveAnswer = false;
  const offers: Array<{ feature: string; verb: string; reason: string }> = [];
  const call = async (args: Record<string, unknown>, sessionId = 'sess-1') => {
    const wrapped = await withFeatureControl(surface, async (req) => {
      offers.push({ feature: req.feature, verb: req.verb, reason: req.reason });
      return approveAnswer;
    }, { present: () => true, send });
    return await wrapped.dispatch('feature_control', args, { signal: new AbortController().signal, sessionId } as never) as Record<string, unknown>;
  };

  // Switch studio
  const switched = await call({ verb: 'switch', feature: 'studio', args: { studio: 'developer' } });
  expect(switched.ok).toBe(true);
  expect(switched.activeStudio).toBe('developer');
  expect(switched.happened).toContain('«Developer»');

  // Take ownership
  const taken = await call({ verb: 'take', feature: 'studio', args: { studio: 'developer', owner: 'alice' } });
  expect(taken.ok).toBe(true);
  expect(taken.owner).toBe('alice');
  expect(taken.happened).toContain('own «Developer»');

  // Close studio
  const closed = await call({ verb: 'close', feature: 'studio', args: { studio: 'developer' } });
  expect(closed.ok).toBe(true);
  expect(closed.closed).toBe(1);
  expect(closed.activeStudio).toBe('basic');

  // Offer studio once with reason, decline is remembered for that task
  approveAnswer = false;
  const offered = await call({ verb: 'offer', feature: 'studio', args: { task: 'Build a 3D booth' } });
  expect(offered.offered).toBe(true);
  expect(offered.declined).toBe(true);
  expect(String(offered.reason)).toContain('Atelier');
  expect(offers.length).toBe(1);

  const repeated = await call({ verb: 'offer', feature: 'studio', args: { task: 'Build a 3D booth' } });
  expect(repeated.offered).toBe(false);
  expect(repeated.repeatPrevented).toBe(true);
  expect(offers.length).toBe(1);

  // Different task can still receive an offer and accept it
  approveAnswer = true;
  const otherTask = await call({ verb: 'offer', feature: 'studio', args: { task: 'Design a pavilion video' } });
  expect(otherTask.offered).toBe(true);
  expect(otherTask.accepted).toBe(true);
  expect(otherTask.activeStudio).toBe('atelier');
  expect(offers.length).toBe(2);

  // Error edges: unknown studio & empty task
  const unknown = await call({ verb: 'switch', feature: 'studio', args: { studio: 'moon' } });
  expect(unknown.ok).toBe(false);
  expect(unknown.code).toBe('unknown-feature');

  const emptyTask = await call({ verb: 'offer', feature: 'studio', args: { task: '   ' } });
  expect(emptyTask.ok).toBe(false);
  expect(emptyTask.code).toBe('bad-request');
});

test('a studio asked for by name opens its window each time, and one that did not open is not called open', async () => {
  const surface = { specs: [], dispatch: async () => null } as unknown as DaemonToolSurface;
  const sent: unknown[] = [];
  let works = true, open = false, answers = true;
  const send = async (request: Record<string, unknown>): Promise<Record<string, unknown>> => {
    if (request.verb === 'list') return { ok: true, features: [{ id: 'atelier', label: 'Atelier', verbs: ['open', 'close'] }] };
    if (request.verb === 'state' && !answers) return { ok: false, code: 'failed' };
    if (request.verb === 'state') return { ok: true, feature: 'atelier', label: 'Atelier', open: open ? [{ feature: 'atelier', label: 'Atelier' }] : [] };
    sent.push([request.verb, request.feature]);
    if (works) open = request.verb !== 'close';
    return works ? { ok: true, feature: 'atelier', label: 'Atelier', open: [] } : { ok: false, code: 'failed', message: 'Atelier did not open.' };
  };
  const say = async (sessionId = 's') => (await withFeatureControl(surface, async () => true, { present: () => true, send }))
    .dispatch('feature_control', { verb: 'open', feature: 'studio', args: { studio: 'atelier' } }, { sessionId, signal: new AbortController().signal } as never) as Promise<{ ok: boolean; happened?: string; code?: string }>;
  expect((await say()).happened).toContain('opened its window');
  expect((await say()).happened).toContain('its window is in front');
  // The person closed the window by hand: the same words open it again, and the answer says that.
  open = false;
  expect((await say()).happened).toContain('opened its window');
  expect(sent).toEqual(Array(3).fill(['open', 'atelier']));
  // Opened from the list on the page, in a conversation that never opened it: it can still be closed by asking.
  const close = async (sessionId: string) => (await withFeatureControl(surface, async () => true, { present: () => true, send }))
    .dispatch('feature_control', { verb: 'close', feature: 'studio', args: { studio: 'atelier' } }, { sessionId, signal: new AbortController().signal } as never) as Promise<{ ok: boolean; code?: string }>;
  expect((await close('new')).ok).toBe(true);
  expect(sent.at(-1)).toEqual(['close', 'atelier']);
  expect(await close('new')).toMatchObject({ ok: false, code: 'not-open' });
  // The app does not say what is open: nothing is claimed about it.
  answers = false;
  expect((await say('other')).happened).toContain('its window is in front');
  answers = true;
  open = false;
  works = false;
  expect(await say()).toEqual({ ok: false, code: 'failed', message: 'Atelier did not open.' } as never);
});

test('incomplete device outcomes never claim an open or close succeeded', async () => {
  const surface = { specs: [], dispatch: async () => null } as unknown as DaemonToolSurface;
  const tool = await withFeatureControl(surface, async () => false, {
    present: () => true,
    send: async (request) => request.verb === 'list'
      ? { ok: true, features: [{ id: 'weave', label: 'Weave canvas', verbs: ['open', 'close'] }] }
      : { ok: true, ...weave },
  });
  for (const verb of ['open', 'close']) {
    const result = await tool.dispatch('feature_control', { verb, feature: 'weave' }, { signal: new AbortController().signal } as never) as Record<string, unknown>;
    expect(result).toEqual({ ok: false, code: 'failed', message: 'The device did not provide enough information to confirm what happened. Check its current state before saying the action succeeded.' });
  }
});

test('malformed open rows and a missing feature cannot become success', async () => {
  const surface = { specs: [], dispatch: async () => null } as unknown as DaemonToolSurface;
  let answer: Record<string, unknown> = {};
  const tool = await withFeatureControl(surface, async () => false, {
    present: () => true,
    send: async (request) => request.verb === 'list'
      ? { ok: true, features: [{ id: 'weave', label: 'Weave canvas', verbs: ['open', 'close'] }] }
      : answer,
  });
  for (const value of [
    { ok: true, label: 'Weave canvas', closed: 1, open: [] },
    { ok: true, ...weave, closed: 1, open: [null] },
    { ok: true, ...weave, closed: 1, open: [{ feature: 'weave' }] },
  ]) {
    answer = value;
    const result = await tool.dispatch('feature_control', { verb: 'close', feature: 'weave' }, { signal: new AbortController().signal } as never) as Record<string, unknown>;
    expect(result.ok).toBe(false);
    expect(result.code).toBe('failed');
  }
});
