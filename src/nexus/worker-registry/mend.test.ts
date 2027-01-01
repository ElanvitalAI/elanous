import { expect, test } from 'bun:test';
import { isHq, type OffloadPolicy } from '../../kit/heavy-offload/index.js';
import { loadOffloadPolicy } from '../../kit/heavy-offload/live.js';
import { repairsItself } from './mend.js';

const policy: OffloadPolicy = loadOffloadPolicy(), roles = [undefined, 'spot', 'server', 'hq'];
/** The real rule for a headquarters, on a machine called `host` while the ledger names `the-hq` as one. */
const machine = (host: string) => (env: Readonly<Record<string, string | undefined>>): boolean => isHq(policy, env, host, ['the-hq']);
const says = (platform: NodeJS.Platform, host: string) => Promise.all(roles.map(role => repairsItself(platform, role ? { [policy.hq.roleEnv]: role } : {}, machine(host))));

test('a Linux server repairs its worker list, unless it is told that it is a headquarters', async () => {
  expect(await says('linux', 'a-server')).toEqual([true, true, true, false]);
});
test('a Linux headquarters never does, whatever its environment says', async () => {
  expect(await says('linux', 'the-hq')).toEqual([false, false, false, false]);
});
test('on a Mac a person decides, also when its environment calls it a server', async () => {
  expect(await says('darwin', 'a-server')).toEqual([false, false, false, false]);
});
test('on Windows a person decides, also when its environment calls it a server', async () => {
  expect(await says('win32', 'a-server')).toEqual([false, false, false, false]);
});
