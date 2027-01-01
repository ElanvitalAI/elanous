import { expect, test } from 'bun:test';
import { runEndingChildEnv } from './run-ending-report-one-id.js';

test('each run ending child receives the source of its own explicit state root', () => {
  const parent = { ELANOUS_STATE_DIR: '/parent', ELANOUS_STATE_DIR_SOURCE: 'derived', KEEP: 'present' };
  expect(runEndingChildEnv('/server', parent)).toEqual({
    ELANOUS_STATE_DIR: '/server', ELANOUS_STATE_DIR_SOURCE: 'explicit', KEEP: 'present',
  });
  expect(runEndingChildEnv('/server-cut', parent)).toEqual({
    ELANOUS_STATE_DIR: '/server-cut', ELANOUS_STATE_DIR_SOURCE: 'explicit', KEEP: 'present',
  });
  expect(parent).toEqual({ ELANOUS_STATE_DIR: '/parent', ELANOUS_STATE_DIR_SOURCE: 'derived', KEEP: 'present' });
});
