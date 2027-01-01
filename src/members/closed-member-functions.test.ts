import { expect, test } from 'bun:test';
import { closedMemberFunctionAt, closedMemberFunctionWords, closedMemberFunctionsReport, readMemberFunctionAvailability } from './closed-member-functions.js';
import { mayUseFeature } from './feature-access-rules.js';

const NAMES = ['voice', 'voice-notes', 'atelier-studio', 'design/canvas', 'skydive'];
const viewers = [undefined, {}, { member: true }, { member: true, company: true }];

test('nothing said closes nothing: the table decides for a signed-out person, a member and the company', () => {
  for (const answer of [undefined, null, 'x', {}, { functions: 'x' }, { functions: [{ id: 'voice' }, { id: 'atelier', state: 'open' }, { id: 'unknown', state: 'closed' }] }]) {
    const functions = readMemberFunctionAvailability(answer);
    expect(functions.map((item) => item.state)).toEqual(['open', 'open', 'open', 'open']);
    for (const viewer of viewers) for (const id of NAMES) {
      expect([id, mayUseFeature(id, viewer).allowed]).toEqual([id, true]);
      expect([id, mayUseFeature(id, { ...viewer, functions }).allowed]).toEqual([id, true]);
    }
  }
  expect(closedMemberFunctionsReport().functions.every((item) => item.state === 'open')).toBe(true);
});

test('the server says one closed: that one goes for everybody, the others stay, and its address gets the one line', () => {
  const functions = readMemberFunctionAvailability(closedMemberFunctionsReport(['free-canvas']));
  for (const viewer of viewers.slice(1)) {
    expect(mayUseFeature('design/canvas', { ...viewer, functions }).allowed).toBe(false);
    expect(['voice', 'voice-notes', 'atelier-studio', 'skydive'].every((id) => mayUseFeature(id, { ...viewer, functions }).allowed)).toBe(true);
  }
  const here = closedMemberFunctionAt('/design/canvas?board=1', functions)!;
  expect(closedMemberFunctionWords(here, true)).toEqual({ line: '자유 캔버스 기능은 지금 닫혀 있습니다.', back: '뒤로' });
  expect(closedMemberFunctionWords(here, false)).toEqual({ line: 'Free canvas is closed right now.', back: 'Back' });
  expect(closedMemberFunctionAt('/voice-notes', functions)).toBeUndefined();
  expect(closedMemberFunctionAt('/design/canvas', undefined)).toBeUndefined();
});
