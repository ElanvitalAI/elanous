#!/usr/bin/env bun
import { effectiveInstanceRoot } from '../src/instance/resolve.js';
import { readDailyCanary, runDailyCanary } from '../src/kit/elan-canary/daily.js';

if (import.meta.main) {
  if (process.argv.slice(2).join(' ') === '--status') {
    console.log(JSON.stringify(readDailyCanary(effectiveInstanceRoot())));
  } else {
    if (process.argv.length > 2) throw new Error('Usage: elan-canary-mission.ts [--status]');
    const row = await runDailyCanary({ stateRoot: effectiveInstanceRoot() });
    console.log(JSON.stringify(row));
    if (row.hintFreeCompletionRate !== 1) console.error(`Canary ${row.status}: ${row.reason}`);
    process.exitCode = row.hintFreeCompletionRate === 1 ? 0 : 1;
  }
}
