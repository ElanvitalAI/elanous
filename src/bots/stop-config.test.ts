import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { userConfigPath } from '../nexus/config/paths.js';
import { buildUserConfig, saveUserConfig } from '../user-config.js';
import { readBotsStopped, writeBotsStopped } from './stop-config.js';
import { BotTurnStop } from './turn-stop.js';

test('bot stop state persists through both config writers and fails closed on invalid state', () => {
  const root = mkdtempSync(join(tmpdir(), 'bots-stop-config-'));
  setElanousConfigDir(root);
  try {
    expect(readBotsStopped()).toBe(false);
    writeBotsStopped(true);
    expect(readBotsStopped()).toBe(true);
    const path = userConfigPath();
    const config = buildUserConfig(path);
    expect(config.chat.botsStopped).toBe(true);
    saveUserConfig(config, path);
    expect(JSON.parse(readFileSync(path, 'utf8')).chat.botsStopped).toBe(true);
    expect(readBotsStopped()).toBe(true);
    writeBotsStopped(false);
    expect(readBotsStopped()).toBe(false);
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    raw.chat.botsStopped = 'broken';
    writeFileSync(path, JSON.stringify(raw));
    expect(() => readBotsStopped()).toThrow('Invalid bots stopped state');
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});

test('a fresh bot turn gate refuses persisted stopped state and invalid config', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bots-stop-restart-'));
  setElanousConfigDir(root);
  try {
    writeBotsStopped(true);
    const gate = new BotTurnStop(readBotsStopped);
    expect(gate.isStopped()).toBe(true);
    expect(() => gate.begin()).toThrow('All bots are stopped');
    writeBotsStopped(false);
    const turn = gate.begin();
    expect(turn.signal.aborted).toBe(false);
    turn.finish();
    const path = userConfigPath();
    writeFileSync(path, '{');
    expect(() => gate.begin()).toThrow();
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});
