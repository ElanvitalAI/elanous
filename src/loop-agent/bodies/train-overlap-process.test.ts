import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { overlapPaths, pollTrainOverlap } from '../../kit/feature-overlap/train-overlap-process.js';
import { trainOverlapTick } from '../../kit/feature-overlap/train-overlap.js';
import { psProcessStartMs } from '../../process/ps-start.js';
import { loadOverlapPolicy } from '../../kit/feature-overlap/index.js';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

test('a 346 second live calculation outlives the round heartbeat', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-overlap-long-'));
  const p = overlapPaths(root); mkdirSync(p.home, { recursive: true });
  const child = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
  await once(child, 'spawn');
  try {
    const started = psProcessStartMs(child.pid!);
    expect(started).not.toBeNull();
    writeFileSync(p.job, JSON.stringify({ id: 'long', at: Date.now() - 346000, fingerprint: 'fp', snapshot: {} }));
    writeFileSync(p.owner, JSON.stringify({ id: 'long', pid: child.pid, started: new Date(started!).toISOString() }));
    const lines: string[] = [];
    await pollTrainOverlap(root, null, Date.now(), { think: false, fp: {}, thoughtAt: null }, 300000, x => lines.push(x), undefined, loadOverlapPolicy().workerTimeoutMs);
    expect(lines.some(x => x.includes('child running'))).toBe(true);
    expect(lines.some(x => x.includes('timed out'))).toBe(false);
    expect(child.exitCode).toBeNull();
  } finally { if (child.exitCode === null && child.signalCode === null) { const ended = once(child, 'exit'); child.kill(); await ended; } }
});

test('expired maps request a replacement even before the sense heartbeat', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-overlap-stale-'));
  const p = overlapPaths(root); mkdirSync(p.home, { recursive: true });
  writeFileSync(p.result, JSON.stringify({ id: 'old', at: Date.now() - 5000, fingerprint: 'old', map: { nodes: [], edges: [], suspects: [], ended: [] } }));
  const lines: string[] = [];
  expect(await pollTrainOverlap(root, null, Date.now(), { think: false, fp: {}, thoughtAt: null }, 1000, x => lines.push(x))).toBeNull();
  expect(lines.some(x => x.includes('stale'))).toBe(true);
  expect(lines.some(x => x.includes('snapshot unavailable'))).toBe(true);
});

test('a map finished on inputs that changed meanwhile is still used once, and the next one starts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-overlap-changed-'));
  const p = overlapPaths(root); mkdirSync(p.home, { recursive: true });
  const at = Date.now(), map = { nodes: [], edges: [], suspects: [], ended: [] };
  writeFileSync(p.result, JSON.stringify({ id: 'done', at, fingerprint: 'inputs of five minutes ago', map }));
  const lines: string[] = [], request = { think: true, fp: { a: 'changed' }, thoughtAt: new Date(at - 60_000).toISOString() };
  expect((await pollTrainOverlap(root, null, at, request, 300_000, x => lines.push(x)))?.id).toBe('done');
  expect(lines.some(x => x.includes('snapshot unavailable'))).toBe(true);
  expect(await pollTrainOverlap(root, null, at, { ...request, thoughtAt: new Date(at + 1).toISOString() }, 300_000, () => {})).toBeNull();
});

test('a newer dead child fences an older successful map', async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-overlap-'));
  const p = overlapPaths(root); mkdirSync(p.home, { recursive: true });
  const now = Date.now();
  writeFileSync(p.job, JSON.stringify({ id: 'new', at: now - 120000, fingerprint: 'fp', snapshot: {} }));
  writeFileSync(p.result, JSON.stringify({ id: 'old', at: now, fingerprint: 'fp', map: { nodes: [], edges: [], suspects: [], ended: [] } }));
  const lines: string[] = [];
  expect(await pollTrainOverlap(root, null, now, { think: false, fp: {}, thoughtAt: null }, 1000, x => lines.push(x))).toBeNull();
  expect(lines.some(x => x.includes('died'))).toBe(true);
  expect(JSON.parse(readFileSync(p.result, 'utf8')).error).toContain('died');
  expect(await pollTrainOverlap(root, null, now, { think: false, fp: {}, thoughtAt: null }, 1000, x => lines.push(x))).toBeNull();
});

test('the map gets the time of its own process, not the budget of a round', async () => {
  const run = (budgetMs?: number) => {
    let clock = 0;
    const root = mkdtempSync(join(tmpdir(), 'train-overlap-budget-'));
    return trainOverlapTick({ stateRoot: root, repo: root, slug: null, governorPolicy: null, gitFree: true, openPrs: [], complete: true, nowMs: 0, ...(budgetMs ? { budgetMs } : {}) }, () => {}, () => (clock += 60_000));
  };
  expect(await run()).toBeNull();
  expect((await run(loadOverlapPolicy().workerTimeoutMs))?.map.nodes).toEqual([]);
});
