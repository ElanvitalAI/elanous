import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { allocateSimIsolation } from '../../simkit/isolation.js';
import { loadSimKitPolicy } from '../../simkit/policy.js';

test('browser/BROWSER-TOOLS-READY-IN-AN-OPEN-TAB', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'tools-ready-form-'));
  const isolation = await allocateSimIsolation(`tools-ready-${process.pid}`, stateRoot, loadSimKitPolicy().isolation);
  const previous = { base: process.env.ELANOUS_SIMKIT_PORT_BASE, count: process.env.ELANOUS_SIMKIT_PORT_COUNT };
  process.env.ELANOUS_SIMKIT_PORT_BASE = String(isolation.ports[0]);
  process.env.ELANOUS_SIMKIT_PORT_COUNT = String(isolation.ports.length);
  try {
    const result = await runSimWorlds({ worldId: 'browser', only: 'BROWSER-TOOLS-READY-IN-AN-OPEN-TAB', stateRoot, runId: 'tools-ready', engine: 'legacy', seed: 1, isolate: 'inline', expectBaseFile: join(import.meta.dir, '../../worlds/expect/browser/browser-tools-ready-in-an-open-tab.json') });
    expect(result.scenarios.map(row => [row.verdict, row.diffFirstLine])).toEqual([['pass', null]]);
  } finally {
    if (previous.base === undefined) delete process.env.ELANOUS_SIMKIT_PORT_BASE; else process.env.ELANOUS_SIMKIT_PORT_BASE = previous.base;
    if (previous.count === undefined) delete process.env.ELANOUS_SIMKIT_PORT_COUNT; else process.env.ELANOUS_SIMKIT_PORT_COUNT = previous.count;
    isolation.release();
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 120_000);
