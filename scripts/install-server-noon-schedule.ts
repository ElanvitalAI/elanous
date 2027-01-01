#!/usr/bin/env bun
import { readFileSync, realpathSync } from 'node:fs';
import { hostname, homedir } from 'node:os';
import { join } from 'node:path';
import { installServerNoonSchedule, liveScheduleRunner } from '../src/hq/server-noon-schedule.js';

try {
  const home = homedir();
  const checkout = join(home, 'source', 'elanous-agent');
  if (realpathSync(join(import.meta.dir, '..')) !== realpathSync(checkout)) throw new Error('run the installer from the deployed server checkout');
  const policy = JSON.parse(readFileSync(join(checkout, 'policies', 'server-noon-tidy.json'), 'utf8')) as { host?: unknown };
  if (typeof policy.host !== 'string') throw new Error('server noon policy host missing');
  console.log(installServerNoonSchedule({ host: hostname(), expectedHost: policy.host, home, bun: process.execPath, run: liveScheduleRunner(checkout) }));
} catch (error) {
  console.error('Server noon schedule installation failed:', error);
  process.exitCode = 1;
}
