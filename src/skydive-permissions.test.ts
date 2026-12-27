import { expect, test } from 'bun:test';
import { createSkydivePermissionFlow } from './skydive-permissions.js';

test('an unrecognized required permission never runs the request', async () => {
  let runs = 0;
  const flow = createSkydivePermissionFlow({ platform: 'win32', read: () => ({ 'screen-input': 'ready' }), open: () => 'allowed' });
  const result = await flow.waitForMissing(['screen' /* not a Windows permission */], () => { runs++; });
  expect(result).toBe('not-run');
  expect(runs).toBe(0);
});
