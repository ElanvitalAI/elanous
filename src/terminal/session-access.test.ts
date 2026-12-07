import { afterEach, expect, test } from 'bun:test';
import {
  initDashboardTerminalSessions,
  _resetDashboardTerminalSessionsForTesting,
} from './session-access.js';
import { getDashboardTerminalSessions as getFromTerminal } from './session-access.js';

afterEach(_resetDashboardTerminalSessionsForTesting);

test('session access returns the initialized singleton', () => {
  _resetDashboardTerminalSessionsForTesting();
  expect(() => getFromTerminal()).toThrow('not initialized');
  const registry = initDashboardTerminalSessions({} as never);
  expect(getFromTerminal()).toBe(registry);
});
