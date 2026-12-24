import { expect, test } from 'bun:test';
import { paidPlansOpen } from './paid-plans.js';
import { mayUseStudio, type StudioAccessQuestion } from './studio-access.js';
import type { StudioDeclaration } from '../plugins/core/studio.js';

type Access = StudioDeclaration['access'];
const on = (plan: string | null, more: StudioAccessQuestion = {}): StudioAccessQuestion => ({ paidOpen: true, plan: { currentTier: () => plan }, ...more });
const ok = (access: Access, ask: StudioAccessQuestion) => mayUseStudio(access, ask).allowed;

test('paid plans are closed as shipped, and only the word true opens them', () => {
  expect(paidPlansOpen()).toBe(false);
  for (const value of [undefined, null, false, 'true', 1, {}, []]) expect(paidPlansOpen(value ?? false)).toBe(false);
  expect(paidPlansOpen(true)).toBe(true);
});

test('until paid plans open nobody is asked for a plan, and a company or hidden studio is still not for everyone', () => {
  const nobody: StudioAccessQuestion = { plan: { currentTier: () => { throw new Error('must not be read'); } } };
  expect(ok({ mode: 'free' }, nobody)).toBe(true);
  expect(ok({ mode: 'part', features: { export: 'pro' } }, { ...nobody, feature: 'export' })).toBe(true);
  expect(ok({ mode: 'paid', plans: ['advanced'] }, nobody)).toBe(true);
  expect(ok({ mode: 'company' }, nobody)).toBe(false);
  expect(ok({ mode: 'hidden' }, nobody)).toBe(false);
  expect(ok({ mode: 'company' }, { ...nobody, company: true })).toBe(true);
  expect(ok({ mode: 'hidden' }, { ...nobody, invited: true })).toBe(true);
});

test('with paid plans open the declaration decides', () => {
  const part: Access = { mode: 'part', features: { canvas: 'free', export: 'pro', film: 'advanced' } };
  const table = (plan: string) => [undefined, 'canvas', 'export', 'film', 'not-named'].map(feature => ok(part, on(plan, feature ? { feature } : {})));
  expect(table('free')).toEqual([true, true, false, false, true]);
  expect(table('pro')).toEqual([true, true, true, false, true]);
  expect(table('advanced')).toEqual([true, true, true, true, true]);
  const paid = (plans?: string[]) => ['free', 'pro', 'advanced'].map(plan => ok({ mode: 'paid', ...(plans && { plans }) }, on(plan)));
  expect(paid(['pro'])).toEqual([false, true, true]);
  expect(paid(['pro', 'advanced'])).toEqual([false, true, true]);
  expect(paid(['advanced'])).toEqual([false, false, true]);
  expect(paid()).toEqual([false, true, true]);
  // A free feature of a paid studio does not open the studio.
  expect(ok({ mode: 'paid', plans: ['pro'], features: { canvas: 'free' } }, on('free', { feature: 'canvas' }))).toBe(false);
});

test('a plan that cannot be read leaves the free part, and says so', () => {
  const part: Access = { mode: 'part', features: { export: 'pro' } };
  for (const plan of [on(null), on('gold'), on('', {}), on(null, { plan: { currentTier: () => { throw new Error('no file'); } } })]) {
    expect(ok(part, plan)).toBe(true);
    expect(mayUseStudio(part, { ...plan, feature: 'export' })).toEqual({ allowed: false, reason: 'This needs the pro plan. Your plan could not be read, so only the free part is open.' });
  }
  expect(ok({ mode: 'paid', plans: [] }, on('advanced'))).toBe(false);
  expect(ok({ mode: 'part', features: { export: 'gold' } }, on('advanced', { feature: 'export' }))).toBe(false);
  expect(ok(part, on('free', { feature: 'constructor' }))).toBe(true);
});
