import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildUserConfig, saveUserConfig } from './user-config.js';
import { readUserConfigObject } from './user-config/read.js';
import { simWorldScenarios } from './ux-sim/sim-world/project/settings-survive-a-power-cut-rest-open.js';

const script = `
import { mock } from 'bun:test';
import * as fs from 'node:fs';
const real = { ...fs }, target = process.argv.at(-1), events = [], fds = new Map();
const renameSync = (a, b) => { if (String(b) === target) events.push('rename'); return real.renameSync(a, b); };
mock.module('node:fs', () => ({ ...real,
  default: { ...real.default, renameSync },
  openSync: (path, ...args) => { const fd = real.openSync(path, ...args); fds.set(fd, String(path)); return fd; },
  fsyncSync: fd => { if (fds.get(fd)?.includes('config.json.tmp')) { events.push('sync'); if (process.env.FAIL_SYNC) throw new Error('sync failed'); } return real.fsyncSync(fd); },
  renameSync,
}));
const { buildUserConfig, saveUserConfig, restoreUserConfig } = await import('./src/user-config.ts');
if (process.env.RESTORE) restoreUserConfig(target);
else saveUserConfig(buildUserConfig(target), target);
console.log(JSON.stringify(events));
`;

test('settings data is synced before replacement', () => {
  const dir = mkdtempSync(join(tmpdir(), 'settings-durable-'));
  try {
    const run = Bun.spawnSync([process.execPath, '-e', script, join(dir, 'config.json')]);
    expect(run.exitCode).toBe(0);
    expect(JSON.parse(run.stdout.toString().trim())).toEqual(['sync', 'rename']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('restored settings are synced before replacement, including on sync failure', () => {
  const dir = mkdtempSync(join(tmpdir(), 'settings-restore-'));
  try {
    const path = join(dir, 'config.json');
    writeFileSync(path, '{"previous":true}\n');
    writeFileSync(`${path}.bak`, '{"restored":true}\n');
    const failed = Bun.spawnSync([process.execPath, '-e', script, path], { env: { ...process.env, RESTORE: '1', FAIL_SYNC: '1' } });
    expect(failed.exitCode).not.toBe(0);
    expect(failed.stderr.toString()).toContain('sync failed');
    expect(readFileSync(path, 'utf8')).toBe('{"previous":true}\n');
    const restored = Bun.spawnSync([process.execPath, '-e', script, path], { env: { ...process.env, RESTORE: '1' } });
    expect(restored.exitCode).toBe(0);
    expect(JSON.parse(restored.stdout.toString().trim())).toEqual(['sync', 'rename']);
    expect(readFileSync(path, 'utf8')).toBe('{"restored":true}\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('durable saves remain recoverable from the kept settings', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'settings-kept-durable-'));
  try {
    const path = join(dir, 'config.json');
    const cfg = buildUserConfig(path);
    cfg.raw = { ...cfg.raw, marker: 'preserved' };
    saveUserConfig(cfg, path);
    expect(JSON.parse(readFileSync(`${path}.kept`, 'utf8')).marker).toBe('preserved');
    writeFileSync(path, 'broken');
    expect(readUserConfigObject(path)?.marker).toBe('preserved');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the real settings writers survive cuts before and after publication', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'settings-cut-proof-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot: dir, recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30_000); // source: #65466 — the scene launches separate processes for each cut

test('a failed settings sync leaves the previous file intact', () => {
  const dir = mkdtempSync(join(tmpdir(), 'settings-durable-'));
  try {
    const path = join(dir, 'config.json');
    writeFileSync(path, '{"previous":true}\n');
    const run = Bun.spawnSync([process.execPath, '-e', script, path], { env: { ...process.env, FAIL_SYNC: '1' } });
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr.toString()).toContain('sync failed');
    expect(readFileSync(path, 'utf8')).toBe('{"previous":true}\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
