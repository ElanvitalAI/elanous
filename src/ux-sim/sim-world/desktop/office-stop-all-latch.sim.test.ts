import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { runSimWorldPackInProcess } from '../kernel.js';
import { openOfficeRun, stopOfficeFromTelegram } from '../../../office/stop-all.js';

test('Telegram owner stop latches every active target until explicit owner unlatch', async () => {
  const inputs = new Set([0, 1, 2, 3]);
  const jobs = new Set([0, 1, 2, 3]);
  const run = openOfficeRun('telegram:692', Array.from({ length: 4 }, (_, i) => ({
    handle: String(i),
    async stopInputs() { inputs.delete(i); return true; },
    async cancelJobs() { jobs.delete(i); return true; },
    onReconnect() { return () => {}; },
  })));
  try {
    const signals: AbortSignal[] = [];
    const queued = Array.from({ length: 4 }, (_, i) => run.bind(String(i)));
    queued.forEach(dispatch => expect(dispatch(signal => signals.push(signal))).toBe(true));
    expect(stopOfficeFromTelegram(693)).toBe(false);
    expect(signals.every(signal => !signal.aborted)).toBe(true);
    expect(stopOfficeFromTelegram(692)).toBe(true);
    expect(signals.every(signal => signal.aborted)).toBe(true);
    for (const dispatch of queued) expect(dispatch(() => { throw new Error('dispatched'); })).toBe(false);
    await new Promise(resolve => setImmediate(resolve));
    expect(inputs.size).toBe(0);
    expect(jobs.size).toBe(0);
    expect(run.rows().map(row => row.status)).toEqual(Array(4).fill('stopped'));
    expect(run.unlatch('telegram:693')).toBe(false);
    expect(run.bind('0')(() => { throw new Error('dispatched before unlatch'); })).toBe(false);
    expect(run.unlatch('telegram:692')).toBe(true);
    expect(run.bind('0')(() => {})).toBe(true);
  } finally { run.close(); }
});

test.each([1, 2, 3, 4, 5])('desktop/OFFICE-STOP-ALL-LATCH-REPAIR seed %i: close active run', async seed => {
  let offline = true;
  const reconnect = new Map<string, () => void>();
  const inputs = new Set<string>();
  const jobs = new Set<string>();
  const requests: string[] = [];
  const targets = Array.from({ length: 4 }, (_, i) => {
    const handle = `${seed}-${i}`;
    return {
      handle,
      async stopInputs() {
        requests.push(`input:${handle}`);
        if (offline && i === 0) return false;
        inputs.delete(handle);
        return true;
      },
      async cancelJobs() {
        requests.push(`job:${handle}`);
        if (offline && i === 0) return false;
        jobs.delete(handle);
        return true;
      },
      onReconnect(callback: () => void) {
        reconnect.set(handle, callback);
        return () => { reconnect.delete(handle); };
      },
    };
  });
  const owner = `owner-${seed}`;
  const run = openOfficeRun(owner, targets);
  const queued = targets.map(pc => run.bind(pc.handle));
  const signals: AbortSignal[] = [];
  queued.forEach((dispatch, i) => expect(dispatch(signal => {
    signals.push(signal);
    inputs.add(targets[i]!.handle);
    jobs.add(targets[i]!.handle);
  })).toBe(true));
  expect(inputs.size).toBe(4);
  expect(jobs.size).toBe(4);

  run.close(); // Shipped entry point, without a preceding stop.
  expect(signals.every(signal => signal.aborted)).toBe(true);
  expect(requests).toEqual(targets.flatMap(pc => [`input:${pc.handle}`, `job:${pc.handle}`]));
  let dispatched = 0;
  for (const dispatch of queued) expect(dispatch(() => dispatched++)).toBe(false);
  for (const pc of targets) expect(run.bind(pc.handle)(() => dispatched++)).toBe(false);
  expect(dispatched).toBe(0);
  expect(run.unlatch(`${owner}-other`)).toBe(false);
  expect(run.unlatch(owner)).toBe(false);
  await new Promise(resolve => setImmediate(resolve));
  expect(run.rows().map(row => row.status)).toEqual(['stop-pending', 'stopped', 'stopped', 'stopped']);
  expect([...inputs]).toEqual([targets[0]!.handle]);
  expect([...jobs]).toEqual([targets[0]!.handle]);
  expect(reconnect.has(targets[0]!.handle)).toBe(true);
  offline = false;
  reconnect.get(targets[0]!.handle)!();
  await new Promise(resolve => setImmediate(resolve));
  expect(requests.slice(-2)).toEqual([`input:${targets[0]!.handle}`, `job:${targets[0]!.handle}`]);
  expect(inputs.size).toBe(0);
  expect(jobs.size).toBe(0);
  expect(run.rows().map(row => row.status)).toEqual(Array(4).fill('stopped'));
  expect(reconnect.size).toBe(0);
});

test.each([1, 2, 3, 4, 5])('desktop/OFFICE-STOP-ALL-LATCH-REPAIR world seed %i', async seed => {
  const runDir = mkdtempSync(join(tmpdir(), 'office-stop-repair-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'desktop', seed, engine: 'graph', only: 'OFFICE-STOP-ALL-LATCH-REPAIR', runDir, packRoot,
      expectFile: join(packRoot, 'expect/desktop/office-stop-all-latch.json'), expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ scenario: 'OFFICE-STOP-ALL-LATCH-REPAIR', verdict: 'pass' })]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});

test.each(['GOAL-OFFICE-STOP-ALL-LATCH-PROOF', 'OFFICE-STOP-ALL-LATCH-RECONNECT',
  'OFFICE-STOP-ALL-LATCH-OWNER'])('desktop/%s', async only => {
  const runDir = mkdtempSync(join(tmpdir(), 'office-stop-'));
  const packRoot = resolve(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'desktop', seed: 1, engine: 'graph', only, runDir, packRoot,
      expectFile: join(packRoot, 'expect/desktop/office-stop-all-latch.json'), expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ scenario: only, verdict: 'pass' })]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
});
