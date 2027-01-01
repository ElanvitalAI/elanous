import { mkdirSync, symlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { sameInstanceRoot, prodInstanceRoot } from '../../../instance/resolve.js';
import { seatStateRootFor } from '../../../context-bus/seat-retro.js';
import { preambleSyncBlockMs, PREAMBLE_SYNC_BLOCK_ENV } from '../../../dashboard/turn-preamble.js';

const home = process.env.HOME!;
if (homedir() !== home) throw new Error('could not isolate HOME');
const real = join(home, 'hqstate');
const prod = prodInstanceRoot();
const test = join(home, 'test');
const alias = join(home, 'alias');
mkdirSync(real); mkdirSync(test);
symlinkSync(real, prod); symlinkSync(real, alias);
const env = { [PREAMBLE_SYNC_BLOCK_ENV]: '300' };
const observed = {
  prod: sameInstanceRoot(real, prod), alias: sameInstanceRoot(alias, prod),
  test: sameInstanceRoot(test, prod), missing: sameInstanceRoot(join(home, 'missing'), prod),
  sameMissing: sameInstanceRoot(join(home, 'missing'), join(home, 'missing')),
  prodSeat: seatStateRootFor(real), testSeat: seatStateRootFor(test),
  prodBlock: preambleSyncBlockMs(env, () => real), testBlock: preambleSyncBlockMs(env, () => test),
};
const expected = { prod: true, alias: true, test: false, missing: false, sameMissing: true,
  prodSeat: join(home, 'elanous-hq', 'seat-state'), testSeat: join(test, 'seat-state'), prodBlock: 0, testBlock: 300 };
console.log(JSON.stringify({ observed, expected }));
