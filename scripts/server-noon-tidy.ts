#!/usr/bin/env bun
// Install a host-local cron entry at 0 12 * * * only after this file is deployed on msb1.
import { hostname, homedir } from 'node:os';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostPath, hostPathAbsolute } from '../src/worker/host-layout.js';
import { serverNoonTidy } from '../src/hq/server-noon-tidy.js';

if (import.meta.main) {
  try {
    const policy = JSON.parse(readFileSync(new URL('../policies/server-noon-tidy.json', import.meta.url), 'utf8')) as { host?: unknown };
    if (typeof policy.host !== 'string' || !policy.host || hostname() !== policy.host) throw new Error('server noon tidy refused: host does not match policy');
    const result = serverNoonTidy(hostPathAbsolute(hostPath('repo')), join(homedir(), '.elanous', 'server-noon-tidy'), new Date());
    console.log(JSON.stringify(result ?? { skipped: true }));
  } catch (error) {
    console.error('Server noon tidy failed:', error);
    process.exitCode = 1;
  }
}
