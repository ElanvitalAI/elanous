import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Worker } from 'node:worker_threads';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { startDaemonBeat } from './trigger-pulse.js';

test('the beat of the daemon runs on an instance without schedules and says why the judge does not listen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'daemon-beat-')), before = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
  const said: string[] = [];
  try {
    setElanousConfigDir(dir);
    const pulse = await startDaemonBeat({ enabled: () => true, startWorker: () => new EventEmitter() as unknown as Worker, say: (state, why) => said.push(`${state}: ${why}`) });
    try { expect(await pulse.beat()).toBe('not-installed'); } finally { pulse.stop(); }
    expect(said).toEqual(['off: no enabled schedule line ticks the triggers of this instance']);
  } finally { if (before) setElanousConfigDir(before, source); else resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); }
});

test('the daemon starts the beat before it asks whether it has workflows', () => {
  const text = readFileSync(new URL('../nexus/index.ts', import.meta.url), 'utf8');
  const beat = text.indexOf('m.startDaemonBeat()'), workflows = text.indexOf('const discoveredWorkflows = discoverWorkflowsForDaemon()');
  expect(beat).toBeGreaterThan(0);
  expect(beat).toBeLessThan(workflows);
});
