import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canBeSavedBeside, insideWriteWall, makeMakerRunFolder, writeWallHere } from './write-wall.js';
import { outsideProgramSkipLine } from '../llm/acp-llm/route.js';
import { _resetAcpBackendInstalledCacheForTest } from '../llm/acp-llm/backends.js';
import { _explainAndLogFallbackCandidatesForTest, _stopReasonForTest } from '../llm.js';

const root = process.getuid?.() === 0;

test('the try leaves nothing behind and does not touch the file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'elanous-test-wall-')), file = join(dir, 'auth.json');
  writeFileSync(file, 'x');
  expect(canBeSavedBeside(file)).toBe(true);
  expect(readdirSync(dir)).toEqual(['auth.json']);
  if (root) return;
  chmodSync(dir, 0o555);
  expect(canBeSavedBeside(file)).toBe(false);
  chmodSync(dir, 0o755);
  expect(readdirSync(dir)).toEqual(['auth.json']);
});

test('inside = chats handed over and the state folder may not be written', () => {
  const dir = mkdtempSync(join(tmpdir(), 'elanous-test-wall-'));
  expect(insideWriteWall({ ELANOUS_SESSION_ROOT: '/x' }, () => dir)).toBe(false);
  if (root) return;
  chmodSync(dir, 0o555);
  expect(insideWriteWall({ ELANOUS_SESSION_ROOT: '/x' }, () => dir)).toBe(true);
  expect(insideWriteWall({}, () => dir)).toBe(false);
  chmodSync(dir, 0o755);
});

test('the run folder is removed by the one who made it', () => {
  const own = makeMakerRunFolder();
  expect(existsSync(own.env.ELANOUS_SESSION_ROOT!) && existsSync(own.env.TMPDIR!)).toBe(true);
  own.end();
  expect(existsSync(own.root)).toBe(false);
});

test('a system without a boundary, and one that cannot start it, are named', () => {
  expect(writeWallHere('win32')).toEqual({ missing: 'this system has none' });
  expect(writeWallHere('darwin', () => false)).toEqual({ missing: 'sandbox-exec could not start here' });
});

test('a brain passed over is named with the reason', () => {
  expect(outsideProgramSkipLine('acp:claude')).toMatch(/^Claude.* was skipped: it is a separate program/);
});

test('inside the boundary an installed separate program is no candidate, and the reader is told which one and why', () => {
  if (root || process.platform === 'win32') return;
  const bin = mkdtempSync(join(tmpdir(), 'elanous-test-wall-')), state = mkdtempSync(join(tmpdir(), 'elanous-test-wall-'));
  writeFileSync(join(bin, 'agy'), '#!/bin/sh\nexit 1\n'); chmodSync(join(bin, 'agy'), 0o755);
  const old = { PATH: process.env.PATH, ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR, ELANOUS_SESSION_ROOT: process.env.ELANOUS_SESSION_ROOT };
  try {
    Object.assign(process.env, { PATH: `${bin}:${old.PATH}`, ELANOUS_STATE_DIR: state, ELANOUS_SESSION_ROOT: join(bin, 'sessions') });
    _resetAcpBackendInstalledCacheForTest();
    expect(_explainAndLogFallbackCandidatesForTest(['grok'], [])).toContain('acp:agy');
    chmodSync(state, 0o555);
    expect(_explainAndLogFallbackCandidatesForTest(['grok'], [])).not.toContain('acp:agy');
    expect(_stopReasonForTest(['grok'])).toContain(outsideProgramSkipLine('acp:agy'));
  } finally {
    chmodSync(state, 0o755);
    for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    _resetAcpBackendInstalledCacheForTest();
  }
});
