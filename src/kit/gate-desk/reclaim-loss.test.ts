import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { selectLightCliRoute } from '../../cli/light-entry-route.js';
import { simCli } from '../../ux-sim/in-process-cli.js';
import { fileDeskStore } from './index.js';
import { deskRoot } from './paths.js';
import { readReclaimLosses } from './reclaim-loss.js';
import { eventsSince as direct } from './events-since.js';
import { eventsSince as live, laneRoomByHost } from './live.js';

test('placement reads an existing overload prescription without duplicating it', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-overload-merge-'));
  try {
    const desk = join(root, 'gate-desk'), ledgerDir = join(root, 'coord-homeostasis');
    mkdirSync(desk); mkdirSync(ledgerDir);
    const ledger = join(ledgerDir, 'prescriptions.jsonl');
    const row = JSON.stringify({ key: 'gate-desk:spot-a:load', state: 'open' }) + '\n';
    writeFileSync(ledger, row);
    const store = fileDeskStore(desk);
    const host = { host: 'spot-a', ok: true, why: '', capacity: null, active: 0, load1: 9, ncpu: 4 };
    expect(laneRoomByHost([host], 0.6, 0.8, () => 8, () => undefined, store)).toEqual([]);
    expect(laneRoomByHost([host], 0.6, 0.8, () => 8, () => undefined, store)).toEqual([]);
    expect(readFileSync(ledger, 'utf8')).toBe(row);
    expect(readFileSync(join(desk, 'events.jsonl'), 'utf8')).not.toContain('overload-prescription-failed');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('main event-reader export and reclaim-loss reader share the same implementation', () => {
  expect(live).toBe(direct);
  const root = mkdtempSync(join(tmpdir(), 'reclaim-loss-merge-'));
  try {
    const row = '{"ev":"infra_interrupted","reason":"spot-reclaimed","key":"k","attempt":1,"kind":"pregate-light","host":"spot-a","at":"2026-12-23T01:00:00.000Z"}\n';
    writeFileSync(join(root, 'events.jsonl'), row);
    expect(live(join(root, 'events.jsonl'), Date.parse('2026-12-22T15:00:00Z'))).toBe(row);
    expect(readReclaimLosses({ root }, '2026-12-23')).toEqual({ day: '2026-12-23', lost: 1, byKind: { 'pregate-light': 1 }, byHost: { 'spot-a': 1 } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('counts spot-reclaimed losses by kind and host, deduplicating attempts and filtering by KST day', () => {
  const root = mkdtempSync(join(tmpdir(), 'reclaim-loss-'));
  try {
    const store = fileDeskStore(root);
    const lines = [
      // 2026-12-22 23:59:00 KST (14:59:00Z) -> 1 minute before midnight in Korea (excluded)
      { ev: 'infra_interrupted', reason: 'spot-reclaimed', key: 'job-before', kind: 'pregate-light', host: 'spot-a', attempt: 1, at: '2026-12-22T14:59:00.000Z' },
      // 2026-12-23 00:01:00 KST (15:01:00Z) -> 1 minute after midnight in Korea (included)
      { ev: 'infra_interrupted', reason: 'spot-reclaimed', key: 'job-1', kind: 'pregate-light', host: 'spot-a', attempt: 1, at: '2026-12-22T15:01:00.000Z' },
      // Same job & attempt twice -> counted once
      { ev: 'infra_interrupted', reason: 'spot-reclaimed', key: 'job-1', kind: 'pregate-light', host: 'spot-a', attempt: 1, at: '2026-12-22T15:01:00.000Z' },
      // Same job, different attempt -> counted separately
      { ev: 'infra_interrupted', reason: 'spot-reclaimed', key: 'job-1', kind: 'pregate-light', host: 'spot-a', attempt: 2, at: '2026-12-23T02:00:00.000Z' },
      // Second kind & second host
      { ev: 'infra_interrupted', reason: 'spot-reclaimed', key: 'job-2', kind: 'sim-scene', host: 'spot-b', attempt: 1, at: '2026-12-23T08:30:00.000Z' },
      // Older event without reason -> not counted
      { ev: 'infra_interrupted', key: 'job-old', kind: 'pregate-light', host: 'spot-a', attempt: 1, at: '2026-12-23T09:00:00.000Z' },
      // Non-reclaim reason -> not counted
      { ev: 'infra_interrupted', reason: 'runner-dead', key: 'job-other', kind: 'sim-scene', host: 'spot-b', attempt: 1, at: '2026-12-23T09:05:00.000Z' },
    ];
    writeFileSync(join(root, 'events.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');

    expect(readReclaimLosses(store, '2026-12-23')).toEqual({
      day: '2026-12-23',
      lost: 3,
      byKind: { 'pregate-light': 2, 'sim-scene': 1 },
      byHost: { 'spot-a': 2, 'spot-b': 1 },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('throws on an unreadable ledger instead of returning zero', () => {
  const root = mkdtempSync(join(tmpdir(), 'reclaim-loss-unreadable-'));
  try {
    const store = fileDeskStore(root);
    // Missing events.jsonl throws
    expect(() => readReclaimLosses(store, '2026-12-23')).toThrow();

    // Unreadable events.jsonl throws (when not running as root)
    const evPath = join(root, 'events.jsonl');
    writeFileSync(evPath, '');
    chmodSync(evPath, 0o000);
    if (process.getuid?.() !== 0) {
      expect(() => readReclaimLosses(store, '2026-12-23')).toThrow();
    }
  } finally {
    try { chmodSync(join(root, 'events.jsonl'), 0o644); } catch { /* ignore */ }
    rmSync(root, { recursive: true, force: true });
  }
});

test('eln job losses [day] outputs one line of text or JSON object', async () => {
  const tmp = mkdtempSync(join(tmpdir(), 'reclaim-loss-cli-'));
  try {
    const tree = resolve(import.meta.dir, '../../..');
    const stateRoot = join(tmp, 'state');
    const desk = deskRoot(stateRoot);
    mkdirSync(desk, { recursive: true });
    writeFileSync(
      join(desk, 'events.jsonl'),
      JSON.stringify({
        ev: 'infra_interrupted',
        reason: 'spot-reclaimed',
        key: 'job-cli-1',
        kind: 'pregate-light',
        host: 'spot-a',
        attempt: 1,
        at: '2026-12-23T01:00:00.000Z',
      }) + '\n',
    );

    expect(selectLightCliRoute(['job', 'losses', '2026-12-23', '--json'])).toBe('job');
    expect(selectLightCliRoute([`--test=${stateRoot}`, 'job', 'losses', '2026-12-23'])).toBe('job');

    const jsonRes = await simCli(['job', 'losses', '2026-12-23', '--json'], {
      mode: 'spawn',
      stateRoot,
      cwd: tree,
      allowPaths: [['job']],
    });
    expect(jsonRes.exitCode).toBe(0);
    expect(JSON.parse(jsonRes.stdout)).toEqual({
      day: '2026-12-23',
      lost: 1,
      byKind: { 'pregate-light': 1 },
      byHost: { 'spot-a': 1 },
    });

    const textRes = await simCli(['job', 'losses', '2026-12-23'], {
      mode: 'spawn',
      stateRoot,
      cwd: tree,
      allowPaths: [['job']],
    });
    expect(textRes.exitCode).toBe(0);
    const outLines = textRes.stdout.trim().split('\n');
    expect(outLines).toHaveLength(1);
    expect(outLines[0]).toContain('2026-12-23');
    expect(outLines[0]).toContain('lost 1');

    // Both CLI spawns must stay on the light `job` route instead of booting the full src/index.ts monolith.
    const spawnDir = join(stateRoot, 'cli-spawn');
    const spawnRows = readdirSync(spawnDir)
      .filter((name) => name.endsWith('.jsonl'))
      .flatMap((name) => readFileSync(join(spawnDir, name), 'utf8').trim().split('\n').filter(Boolean))
      .map((row) => JSON.parse(row) as { route?: string; argv?: string[] });
    expect(spawnRows).toHaveLength(2);
    expect(spawnRows.every((row) => row.route === 'light' && row.argv?.[0] === 'job' && row.argv?.[1] === 'losses')).toBe(true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}, 30_000);
