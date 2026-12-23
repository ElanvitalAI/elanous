import { expect, test } from 'bun:test';
import { measureWindowsScreen, selectWindowsGuest } from './windows-screen.js';
import type { GuestReport } from './guests.js';

const report: GuestReport = { found: true, edition: 'pro', fits: 1, say: 'Ready', guests: [
  { id: 'guest-id', name: 'Guest', state: 'running', windows: true, ours: true, memoryMb: 4096, signedIn: true, can: 'ready', why: 'Ready' },
] };
test('measures only an answering signed-in Windows guest', async () => {
  const calls: string[][] = [];
  expect(await measureWindowsScreen({ report, run: args => { calls.push(args); return { status: 0, stdout: '{"width":1366,"height":768}' }; } })).toEqual({ measured: true, width: 1366, height: 768 });
  expect(calls[0]?.slice(0, 3)).toEqual(['exec', 'guest-id', '--current-user']);
});
test('no guest and failures are not measurements', async () => {
  expect(selectWindowsGuest({ ...report, guests: [] })).toEqual({ reason: 'No signed-in Windows virtual PC is running.' });
  expect(await measureWindowsScreen({ report: { ...report, found: false, say: 'Cannot inspect.' }, run: () => { throw Error('must not call'); } })).toEqual({ measured: false, reason: 'Cannot inspect.' });
  expect(await measureWindowsScreen({ report, run: () => ({ status: 0, stdout: '{}' }) })).toEqual({ measured: false, reason: 'The Windows screen could not be measured.' });
  expect(await measureWindowsScreen({ report, run: () => ({ status: null, stdout: '', timedOut: true }) })).toEqual({ measured: false, reason: 'The Windows screen did not answer.' });
});
