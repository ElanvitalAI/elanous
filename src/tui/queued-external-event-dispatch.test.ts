import { expect, test } from 'bun:test';
import { dispatchQueuedExternalEventOne } from './entry.js';
import * as dispatch from './queued-external-event-dispatch.js';

test('TUI entry delegates queued notices to the standalone dispatch module', () => {
  expect(dispatch).toHaveProperty('dispatchQueuedExternalEventOne', dispatchQueuedExternalEventOne);
});
