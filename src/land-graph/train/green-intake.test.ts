import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pregateGreenDir } from '../../commitment/pregate-receipt-dir.js';
import { writePregateReceipt } from '../../kit/receipt/index.js';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import { createGreenIntake } from './green-intake.js';
import { fileQueueStore, landTrainQueuePath } from './queue.js';
import { loadLandTrainPolicyFile } from './live.js';
import { parseLandTrainPolicy } from './plan.js';

test('GREEN intake uses the configured queue and creates exactly one line across retry and concurrent sweeps', async () => {
  const root = mkdtempSync(join(tmpdir(), 'green-intake-'));
  try {
    const env = { LAND_TRAIN_QUEUE: join(root, 'lane.queue'), ELANOUS_PREGATE_GREEN_DIR: join(root, 'GREEN') };
    const dir = pregateGreenDir(env);
    const queue = fileQueueStore(landTrainQueuePath(root, env));
    const head = 'a'.repeat(40);
    const receipt = `1-${head.slice(0, 12)}-fixture`;
    writePregateReceipt(join(dir, receipt), { pr: 1, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    const at = Date.UTC(2026, 11, 7);
    utimesSync(join(dir, receipt, 'receipt.json'), at / 1000, at / 1000);
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const limits = { cap: policy.intake.greenReadmitCap!, tickMs: policy.intake.idleSec * 1000, windowMs: policy.train.receiptMaxAgeMin * 60_000 };
    const pr = { head, state: 'OPEN', draft: false, roundCap: false };
    const deps = { dir, queue, ledger: () => {}, ledgerFile: join(root, 'train.jsonl'),
      now: () => at, readCurrent: () => pr, facts: async () => new Map([[1, pr]]) };
    const lock = `${env.LAND_TRAIN_QUEUE}.lock`;
    const release = tryAdvisoryFileLock(lock)!;
    expect(release).toBeFunction();
    try {
      await createGreenIntake(deps, limits).sweep();
      expect(queue.snapshot()).toBe('');
    } finally { release(); }
    await Promise.all([createGreenIntake(deps, limits).sweep(), createGreenIntake(deps, limits).sweep()]);
    await createGreenIntake(deps, limits).sweep();
    expect(readFileSync(env.LAND_TRAIN_QUEUE, 'utf8')).toBe(`1|p1 green-intake head=${head.slice(0, 12)} receipt=${receipt}\n`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('GREEN intake retries provisional skips and rechecks the current PR outside the queue lock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'green-intake-'));
  try {
    const dir = join(root, 'GREEN');
    const file = join(root, 'lane.queue');
    const queue = fileQueueStore(file);
    const head = 'a'.repeat(40);
    const receipt = `1-${head.slice(0, 12)}-fixture`;
    const at = Date.UTC(2026, 11, 7);
    writePregateReceipt(join(dir, receipt), { pr: 1, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    utimesSync(join(dir, receipt, 'receipt.json'), at / 1000, at / 1000);
    writeFileSync(file, `1|p1 head=${head.slice(0, 12)}\n`);
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const pr = { head, state: 'OPEN', draft: true, roundCap: false };
    let current = { ...pr };
    const rows: Record<string, unknown>[] = [];
    const intake = createGreenIntake({
      dir, queue, now: () => at, ledger: row => rows.push(row), ledgerFile: join(root, 'train.jsonl'),
      facts: async () => new Map([[1, { ...pr }]]),
      readCurrent: () => {
        // The GitHub recheck runs before the queue lock (the locked section only reads and renames the queue).
        const release = tryAdvisoryFileLock(`${file}.lk`);
        expect(release).toBeFunction();
        release?.();
        return current;
      },
    }, { cap: policy.intake.greenReadmitCap!, tickMs: policy.intake.idleSec * 1000, windowMs: policy.train.receiptMaxAgeMin * 60_000 });

    await intake.sweep();
    pr.draft = false;
    pr.roundCap = true;
    await intake.sweep();
    pr.roundCap = false;
    await intake.sweep();
    writeFileSync(file, '');
    current = { ...pr, head: 'b'.repeat(40), state: 'CLOSED' };
    await intake.sweep();
    expect(queue.snapshot()).toBe('');
    expect(rows.map(row => row.why)).toEqual(['draft', 'round-cap', 'in-queue', 'stale-head']);
    current = { ...pr };
    await intake.sweep();
    expect(queue.snapshot()).toBe(`1|p1 green-intake head=${head.slice(0, 12)} receipt=${receipt}\n`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('GREEN intake scene: killed right after the queue rename, the restart keeps the re-admission cap and sends exactly one owner card', async () => {
  const root = mkdtempSync(join(tmpdir(), 'green-intake-kill-'));
  try {
    const dir = join(root, 'GREEN');
    const file = join(root, 'lane.queue');
    const ledgerFile = join(root, 'train.jsonl');
    const store = fileQueueStore(file);
    const head = 'c'.repeat(40);
    const cap = 2;
    const limits = { cap, tickMs: 1000, windowMs: 86_400_000 };
    const base = Date.UTC(2026, 11, 7);
    let clock = base;
    const receipt = (n: number) => {
      const name = `7-${head.slice(0, 12)}-r${n}`;
      writePregateReceipt(join(dir, name), { pr: 7, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
      const at = base + n * 60_000;
      utimesSync(join(dir, name, 'receipt.json'), at / 1000, at / 1000);
      clock = at + 1000;
      return name;
    };
    const cards: string[] = [];
    const pr = { head, state: 'OPEN', draft: false, roundCap: false };
    const boot = (queue: typeof store) => createGreenIntake({
      dir, queue, ledgerFile, now: () => clock, readCurrent: () => pr, facts: async () => new Map([[7, pr]]),
      ledger: row => appendFileSync(ledgerFile, JSON.stringify(row) + '\n'),
      card: (to: string) => { cards.push(to); },
    } as Parameters<typeof createGreenIntake>[0], limits);
    // The train takes the line and the car departs (stale-divert) — the drop that GREEN intake re-boards.
    const depart = (intake: ReturnType<typeof boot>) => {
      expect(store.transact(q => q.split('\\n').filter(l => l && !l.startsWith('7|')).map(l => l + '\\n').join(''))).toBe(true);
      intake.departure(7, head, clock); clock += 1000;
    };
    const lines = () => store.snapshot().split('\n').filter(Boolean);

    let intake = boot(store);
    receipt(1); await intake.sweep(); depart(intake);     // first boarding (repeats 0)
    receipt(2); await intake.sweep(); depart(intake);     // re-admission 1
    receipt(3);
    // Re-admission 2 (= cap): the process dies right after the queue rename, before the commit is written.
    const killed = { ...store, transact: (u: Parameters<typeof store.transact>[0]) => { store.transact(u); throw new Error('SIGKILL'); } };
    await expect(boot(killed).sweep()).rejects.toThrow('SIGKILL');
    expect(lines()).toEqual([`7|p1 green-intake head=${head.slice(0, 12)} receipt=7-${head.slice(0, 12)}-r3`]);
    expect(readFileSync(ledgerFile, 'utf8')).toContain('"event":"train.green-intake-intent"');

    // Restart: recovery commits the admission the queue already holds — it is counted, not re-admitted.
    intake = boot(store);
    const rows = readFileSync(ledgerFile, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    expect(rows.filter(r => r.event === 'train.green-intake').at(-1)).toMatchObject({ repeats: 2, recovered: true });
    await intake.sweep();
    expect(lines()).toHaveLength(1);
    depart(intake);

    // A fresh GREEN past the cap is refused: no queue line, one owner card — also across another restart.
    receipt(4); await intake.sweep();
    expect(lines()).toEqual([]);
    clock += 5000;
    await boot(store).sweep();
    await intake.sweep();
    expect(lines()).toEqual([]);
    expect(cards).toEqual(['TRAIN-MANAGER']);
    const admitted = readFileSync(ledgerFile, 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(r => r.event === 'train.green-intake');
    expect(admitted.map(r => r.repeats)).toEqual([0, 1, 2]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
