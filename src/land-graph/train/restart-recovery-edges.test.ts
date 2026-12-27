import { expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileQueueStore, reconcileRestartQueue, serveQueue } from './queue.js';
import { emptyTrainResult } from './body.js';
import { serveLandTrain } from '../../cli/land-train-cli.js';
import { livePaths, loadLandTrainPolicyFile } from './live.js';
import { parseLandTrainPolicy } from './plan.js';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import { restartScenarioEnv } from '../../ux-sim/sim-world/supervisors/train-serve-restart-drain-only-rest-c2.js';

const now = Date.parse('2026-12-23T12:00:00Z');
const ledger = JSON.stringify({ at: '2026-12-23T11:59:00Z', event: 'train.take', prs: [70101, 70102] });
const moduleUrl = new URL('./queue.ts', import.meta.url).href;

async function waitFor(predicate: () => boolean) {
  const deadline = Date.now() + 10_000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('child did not reach barrier');
    await Bun.sleep(10);
  }
}

test('serve restart does not recover completed refusals or culprits', async () => {
  const root = mkdtempSync(join(tmpdir(), 'restart-completed-'));
  const file = join(root, 'queue'), ledgerFile = join(root, 'train.jsonl');
  const env = { ...process.env, HOME: root, ELANOUS_STATE_DIR: root, LAND_TRAIN_REPO: root };
  const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
  policy.intake = { ...policy.intake, workers: 1, idleSec: 0.001 };
  const fixturePrs = [70111, 70112, 70113];
  policy.train = { ...policy.train, minCars: fixturePrs.length, maxCars: fixturePrs.length };
  const head = 'a'.repeat(40);
  const queue = fileQueueStore(file);
  const rows: Record<string, unknown>[] = [];
  const record = (row: Record<string, unknown>) => {
    rows.push(row);
    appendFileSync(ledgerFile, JSON.stringify({ at: new Date(now).toISOString(), ...row }) + '\n');
  };
  try {
    writeFileSync(file, '70111|one\n70112|two\n70113|three\n');
    await serveQueue({ queue, ledger: record, now: () => now, wait: async () => { await Bun.sleep(1); },
      stop: () => rows.some(row => row.event === 'train.serve-done'),
      resolve: async prs => ({ cars: prs.map(pr => ({ pr, head, files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'green' })), skipped: [] }),
      runTrain: async () => ({ ...emptyTrainResult(), status: 'done', landed: [{ pr: 70111, head, train: 1 }],
        refused: [{ pr: 70112, head, why: 'refused' }], culprits: [{ pr: 70113, head, why: 'repair' }] }),
    }, policy);
    expect(rows.find(row => row.event === 'train.take')?.prs).toEqual([70111, 70112, 70113]);
    expect(rows.find(row => row.event === 'train.serve-done')).toMatchObject({ landed: [70111], refused: [70112], culprits: [70113] });
    expect(readFileSync(file, 'utf8')).toBe('');
    const paths = { ...livePaths(env), seatState: root, stateRoot: root, repo: root, ledgerFile };
    const restart = () => serveLandTrain(policy, paths, { queue, ledger: record, now: () => now, stop: () => true,
      resolve: async () => ({ cars: [], skipped: [] }), runTrain: async () => { throw new Error('unexpected departure'); } },
    { wait: async () => {} }, undefined, env);
    await restart();
    await restart();
    expect(readFileSync(file, 'utf8')).toBe('');
    expect(rows.filter(row => row.event === 'train.serve-restart-reconcile').map(row => row.requeued)).toEqual([[], []]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 20_000);

test('simultaneous processes preserve every queue item and retries do not duplicate them', async () => {
  const root = mkdtempSync(join(tmpdir(), 'restart-race-'));
  const file = join(root, 'queue');
  writeFileSync(file, '70100|existing\n');
  const code = `import { existsSync, writeFileSync } from 'node:fs';
    import { fileQueueStore, reconcileRestartQueue } from ${JSON.stringify(moduleUrl)};
    const [file, ready, start, ledger, now] = process.argv.slice(1);
    writeFileSync(ready, 'ready');
    while (!existsSync(start)) await Bun.sleep(5);
    try { reconcileRestartQueue(fileQueueStore(file), ledger, Number(now)); console.log('reconciled'); }
    catch (e) { console.log(String(e)); process.exitCode = 2; }`;
  const start = join(root, 'start');
  const children = [1, 2].map(i => Bun.spawn([process.execPath, '-e', code, file, join(root, `ready${i}`), start, ledger, String(now)], { stdout: 'pipe', stderr: 'pipe' }));
  try {
    await waitFor(() => existsSync(join(root, 'ready1')) && existsSync(join(root, 'ready2')));
    writeFileSync(start, 'go');
    const exits = await Promise.all(children.map(c => c.exited));
    const outputs = await Promise.all(children.map(async c => [await new Response(c.stdout).text(), await new Response(c.stderr).text()]));
    expect(exits.some(code => code === 0)).toBe(true);
    for (let i = 0; i < exits.length; i++) {
      if (exits[i] !== 0) {
        expect(outputs[i]![0]).toContain('queue lock unavailable');
        expect(exits[i]).toBe(2);
      }
    }
    reconcileRestartQueue(fileQueueStore(file), ledger, now);
    expect(readFileSync(file, 'utf8')).toBe('70101|restart-recovered: in-flight train\n70102|restart-recovered: in-flight train\n70100|existing\n');
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);

test('restart after a process dies before queue replacement preserves old and recovered rows', async () => {
  const root = mkdtempSync(join(tmpdir(), 'restart-cut-'));
  const file = join(root, 'queue'), marker = join(root, 'cut');
  writeFileSync(file, '70100|existing\n');
  const code = `import { writeFileSync } from 'node:fs';
    import { fileQueueStore } from ${JSON.stringify(moduleUrl)};
    const [file, marker] = process.argv.slice(1);
    fileQueueStore(file).transact(before => {
      writeFileSync(file + '.intake', 'partial');
      writeFileSync(marker, before);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000);
      return before;
    });`;
  const child = Bun.spawn([process.execPath, '-e', code, file, marker], { stdout: 'pipe', stderr: 'pipe' });
  try {
    await waitFor(() => existsSync(marker));
    expect(readFileSync(file, 'utf8')).toBe('70100|existing\n');
    child.kill('SIGKILL');
    await child.exited;
    reconcileRestartQueue(fileQueueStore(file), ledger, now);
    reconcileRestartQueue(fileQueueStore(file), ledger, now);
    expect(readFileSync(file, 'utf8')).toBe('70101|restart-recovered: in-flight train\n70102|restart-recovered: in-flight train\n70100|existing\n');
  } finally {
    if (child.exitCode === null) child.kill();
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);

test('serve retries a temporarily busy queue before reporting recovery', async () => {
  const root = mkdtempSync(join(tmpdir(), 'restart-busy-'));
  const file = join(root, 'queue'), ledgerFile = join(root, 'train.jsonl');
  writeFileSync(file, '70100|existing\n');
  writeFileSync(ledgerFile, ledger + '\n');
  const env = { ...process.env, HOME: root, ELANOUS_STATE_DIR: root, LAND_TRAIN_REPO: root };
  const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
  const paths = { ...livePaths(env), seatState: root, stateRoot: root, repo: root, ledgerFile };
  const rows: Record<string, unknown>[] = [];
  const lock = tryAdvisoryFileLock(`${file}.lk`);
  expect(lock).not.toBeNull();
  let waits = 0;
  try {
    await serveLandTrain(policy, paths, {
      queue: fileQueueStore(file), ledger: row => rows.push(row), now: () => now, stop: () => true,
      resolve: async () => ({ cars: [], skipped: [] }), runTrain: async () => { throw new Error('unexpected departure'); },
    }, { wait: async () => { waits++; lock!(); } }, undefined, env);
    expect(waits).toBe(1);
    expect(rows.some(row => row.event === 'train.serve-restart-reconcile')).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('70101|restart-recovered: in-flight train\n70102|restart-recovered: in-flight train\n70100|existing\n');
  } finally { lock?.(); rmSync(root, { recursive: true, force: true }); }
});

test('serve reports a persistently busy queue as failure after bounded retries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'restart-timeout-'));
  const file = join(root, 'queue'), ledgerFile = join(root, 'train.jsonl');
  writeFileSync(file, '70100|existing\n');
  writeFileSync(ledgerFile, ledger + '\n');
  const env = { ...process.env, HOME: root, ELANOUS_STATE_DIR: root, LAND_TRAIN_REPO: root };
  const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
  const paths = { ...livePaths(env), seatState: root, stateRoot: root, repo: root, ledgerFile };
  const lock = tryAdvisoryFileLock(`${file}.lk`);
  expect(lock).not.toBeNull();
  const rows: Record<string, unknown>[] = [];
  let waits = 0;
  try {
    await expect(serveLandTrain(policy, paths, {
      queue: fileQueueStore(file), ledger: row => rows.push(row), now: () => now, stop: () => true,
      resolve: async () => ({ cars: [], skipped: [] }), runTrain: async () => { throw new Error('unexpected departure'); },
    }, { wait: async () => { waits++; } }, undefined, env)).rejects.toThrow('queue lock unavailable');
    expect(waits).toBe(49);
    expect(rows.some(row => row.event === 'train.serve-restart-reconcile')).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('70100|existing\n');
  } finally { lock?.(); rmSync(root, { recursive: true, force: true }); }
});

test('serve rejects an unreadable ledger and recovers after the ledger becomes readable', async () => {
  const root = mkdtempSync(join(tmpdir(), 'restart-ledger-'));
  const file = join(root, 'queue'), ledgerFile = join(root, 'train.jsonl');
  writeFileSync(file, '70100|existing\n');
  mkdirSync(ledgerFile);
  const env = { ...process.env, HOME: root, ELANOUS_STATE_DIR: root, LAND_TRAIN_REPO: root };
  const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
  const paths = { ...livePaths(env), seatState: root, stateRoot: root, repo: root, ledgerFile };
  const rows: Record<string, unknown>[] = [];
  const deps = { queue: fileQueueStore(file), ledger: (row: Record<string, unknown>) => rows.push(row), now: () => now, stop: () => true,
    resolve: async () => ({ cars: [], skipped: [] }), runTrain: async () => { throw new Error('unexpected departure'); } };
  const serve = () => serveLandTrain(policy, paths, deps, { wait: async () => {} }, undefined, env);
  try {
    await expect(serve()).rejects.toThrow();
    expect(rows.some(row => row.event === 'train.serve-restart-reconcile')).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('70100|existing\n');
    rmSync(ledgerFile, { recursive: true });
    writeFileSync(ledgerFile, ledger + '\n');
    await serve();
    await serve();
    expect(readFileSync(file, 'utf8')).toBe('70101|restart-recovered: in-flight train\n70102|restart-recovered: in-flight train\n70100|existing\n');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('restart scenario stamps derived state-dir provenance beside its isolated root', () => {
  const root = '/tmp/restart-capsule';
  expect(restartScenarioEnv(root, {})).toMatchObject({ ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'derived' });
});

test('unreadable queue is an error and does not become empty successful recovery', () => {
  const root = mkdtempSync(join(tmpdir(), 'restart-unread-'));
  try {
    expect(() => reconcileRestartQueue(fileQueueStore(root), ledger, now)).toThrow();
    expect(existsSync(root)).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
