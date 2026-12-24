import { expect, test } from 'bun:test';
import { pickRoad, type AvailableRoads } from './pick-road.js';

const all: AvailableRoads = { apiCheck: 'answered', browser: 'open', screen: 'available' };
test('a confirmed signed API takes precedence', () => {
  expect(pickRoad({ signedApiForStep: true }, all)).toMatchObject({ road: 'api', passedOver: [] });
});
test('unsigned, failed and unknown API checks do not qualify', () => {
  expect(pickRoad({ signedApiForStep: false }, all).road).toBe('browser');
  for (const apiCheck of ['failed', 'unknown'] as const)
    expect(pickRoad({ signedApiForStep: true }, { ...all, apiCheck }).road).toBe('browser');
});
test('only confirmed browser and screen roads qualify', () => {
  expect(pickRoad({ signedApiForStep: false }, { ...all, browser: 'may-open' }).road).toBe('browser');
  const screen = pickRoad({ signedApiForStep: false }, { ...all, browser: 'unknown' });
  expect(screen.road).toBe('screen');
  expect(screen.passedOver.map(p => p.road)).toEqual(['api', 'browser']);
  const none = pickRoad({ signedApiForStep: false }, { ...all, browser: 'unavailable', screen: 'unknown' });
  expect(none.road).toBeNull();
  expect(none.passedOver.map(p => p.road)).toEqual(['api', 'browser', 'screen']);
});
