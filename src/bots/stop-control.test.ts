import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../elanous-config-dir.js';
import { clonePreset } from '../persona/presets.js';
import { _resetGlobalPersonaRegistryForTest, reloadGlobalPersonaRegistry } from '../persona/global-registry.js';
import { openSchedulesDb } from '../domains/schedule-registry.js';
import { setChatClockJob, chatClockJobs } from '../domains/chat-clock.js';
import { botTurnStop } from './turn-stop.js';
import { botsStopped, startBots, stopAllBots } from './stop-control.js';

test('stop all persists, cancels work and stops only bot automations; restart is explicit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bot-stop-control-'));
  const oldState = process.env.ELANOUS_STATE_DIR, oldDir = process.env.ELANOUS_PERSONAS_DIR;
  process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_PERSONAS_DIR = join(root, 'personas');
  setElanousConfigDir(root);
  try {
    const db = openSchedulesDb();
    const job = { title: 'Reminder', prompt: 'Summarize', rule: '0 9 * * *', timezone: 'UTC', session_id: null };
    const owned = setChatClockJob(db, { ...job, automationId: 'bot' });
    const other = setChatClockJob(db, { ...job, automationId: 'other' });
    db.close();
    clonePreset('secretary', 'Test', { bot: { memory: true, connections: [], automations: [owned], callableBy: 'me' } });
    await reloadGlobalPersonaRegistry(process.env.ELANOUS_PERSONAS_DIR);
    const active = botTurnStop.begin();
    await stopAllBots();
    expect(active.signal.aborted).toBe(true);
    expect(botsStopped()).toBe(true);
    expect(() => botTurnStop.begin()).toThrow('All bots are stopped');
    const after = openSchedulesDb();
    expect(chatClockJobs(after).map(row => row.id)).toEqual([other]);
    startBots();
    expect(botsStopped()).toBe(false);
    expect(chatClockJobs(after).map(row => row.id)).toEqual([other]);
    const resumed = botTurnStop.begin(); resumed.finish(); after.close();
  } finally {
    startBots(); _resetGlobalPersonaRegistryForTest(); resetElanousConfigDir();
    if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
    if (oldDir === undefined) delete process.env.ELANOUS_PERSONAS_DIR; else process.env.ELANOUS_PERSONAS_DIR = oldDir;
    rmSync(root, { recursive: true, force: true });
  }
});

test('unsupported bot automation reports failure and leaves bot admission stopped', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bot-stop-unsupported-'));
  const oldState = process.env.ELANOUS_STATE_DIR, oldDir = process.env.ELANOUS_PERSONAS_DIR;
  process.env.ELANOUS_STATE_DIR = root; process.env.ELANOUS_PERSONAS_DIR = join(root, 'personas'); setElanousConfigDir(root);
  try {
    clonePreset('secretary', 'Unsupported', { bot: { memory: true, connections: [], automations: ['missing'], callableBy: 'me' } });
    await reloadGlobalPersonaRegistry(process.env.ELANOUS_PERSONAS_DIR);
    await expect(stopAllBots()).rejects.toThrow('Unsupported bot automation');
    expect(botsStopped()).toBe(true);
    expect(() => botTurnStop.begin()).toThrow('All bots are stopped');
  } finally {
    startBots(); _resetGlobalPersonaRegistryForTest(); resetElanousConfigDir();
    if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
    if (oldDir === undefined) delete process.env.ELANOUS_PERSONAS_DIR; else process.env.ELANOUS_PERSONAS_DIR = oldDir;
    rmSync(root, { recursive: true, force: true });
  }
});
