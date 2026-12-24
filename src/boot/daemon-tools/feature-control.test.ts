import { expect, test } from 'bun:test';
import type { FeatureResult } from '../../maturity/desktop-features.js';
import { sayWhatHappened, withFeatureControl } from './feature-control.js';
import type { DaemonToolSurface } from './types.js';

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
