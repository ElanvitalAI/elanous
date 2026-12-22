import { expect, mock, test } from 'bun:test';
import { openOfficeRun } from './stop-all.js';

test('a reconnect racing a failed PS acknowledgement survives runner teardown', async () => {
  const first = Promise.withResolvers<boolean>();
  const cancelJobs = mock(async () => true).mockImplementationOnce(() => first.promise);
  let reconnect: (() => void) | undefined;
  const run = openOfficeRun('fixture', [{
    handle: '0',
    async stopInputs() { return true; },
    cancelJobs,
    onReconnect(listener) {
      reconnect = listener;
      return () => { reconnect = undefined; };
    },
  }]);
  const stopped = run.stop();
  run.close();
  expect(run.rows()[0]?.status).toBe('stop-pending');
  reconnect!();
  first.resolve(false);
  await stopped;
  expect(cancelJobs).toHaveBeenCalledTimes(2);
  expect(run.rows()[0]?.status).toBe('stopped');
  expect(reconnect).toBeUndefined();
  expect(run.unlatch('fixture')).toBe(false);
});
