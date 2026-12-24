import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localHandModel } from './hand-model.js';

test('TUI selection takes precedence over the native session index', () => {
  expect(localHandModel({ ELANOUS_LLM_PROVIDER: 'sim-provider', ELANOUS_LLM_MODEL: 'sim-model', CODEX_THREAD_ID: 'missing' })).toBe('sim-provider/sim-model');
});

test('native CLI reads the indexed session and the last recorded turn, without searching the session tree', () => {
  const home = mkdtempSync(join(tmpdir(), 'hand-model-index-'));
  try {
    const dir = join(home, 'sessions', '2026', '12', '24');
    mkdirSync(dir, { recursive: true });
    const rollout = join(dir, 'rollout-thread.jsonl');
    writeFileSync(rollout, ['sim-first', 'sim-next'].map(model => JSON.stringify({ type: 'turn_context', payload: { model } })).join('\n'));
    const db = new Database(join(home, 'state_5.sqlite'), { create: true });
    try { db.run('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL)'); db.run('INSERT INTO threads VALUES (?, ?)', ['thread', rollout]); } finally { db.close(); }
    expect(localHandModel({ CODEX_HOME: home, CODEX_THREAD_ID: 'thread' })).toBe('sim-next');
    expect(localHandModel({ CODEX_HOME: home, CODEX_THREAD_ID: 'not-indexed' })).toBeNull();
    rmSync(join(home, 'state_5.sqlite'));
    expect(localHandModel({ CODEX_HOME: home, CODEX_THREAD_ID: 'thread' })).toBeNull();
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('an index cannot redirect the session reader outside its sessions directory', () => {
  const home = mkdtempSync(join(tmpdir(), 'hand-model-boundary-'));
  try {
    mkdirSync(join(home, 'sessions'));
    const outside = join(home, 'other.jsonl');
    writeFileSync(outside, JSON.stringify({ type: 'turn_context', payload: { model: 'sim-other' } }));
    const db = new Database(join(home, 'state_5.sqlite'), { create: true });
    try { db.run('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL)'); db.run('INSERT INTO threads VALUES (?, ?)', ['thread', outside]); } finally { db.close(); }
    expect(localHandModel({ CODEX_HOME: home, CODEX_THREAD_ID: 'thread' })).toBeNull();
  } finally { rmSync(home, { recursive: true, force: true }); }
});
