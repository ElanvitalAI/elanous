import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pregateGreenDir } from '../../commitment/pregate-receipt-dir.js';
import { writePregateReceipt } from '../../kit/receipt/index.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy } from '../../kit/receipt-identity/index.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';
import { createGreenIntake, type GreenCarries } from './green-intake.js';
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

test('GREEN intake preserves an existing P0 car while admitting ordinary cars as P1', async () => {
  const root = mkdtempSync(join(tmpdir(), 'green-intake-p0-'));
  try {
    const dir = join(root, 'GREEN');
    const queue = fileQueueStore(join(root, 'lane.queue'));
    const head = 'a'.repeat(40);
    const at = Date.UTC(2026, 11, 7);
    const facts = new Map([1, 2].map(pr => [pr, { head, state: 'OPEN', draft: false, roundCap: false }]));
    queue.transact(() => `1|p0 head=${'b'.repeat(12)}\n`);
    for (const pr of facts.keys()) {
      const receipt = `${pr}-${head.slice(0, 12)}-fixture`;
      writePregateReceipt(join(dir, receipt), { pr, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
      utimesSync(join(dir, receipt, 'receipt.json'), at / 1000, at / 1000);
    }
    await createGreenIntake({ dir, queue, ledger: () => {}, ledgerFile: join(root, 'train.jsonl'), now: () => at,
      facts: async () => facts, readCurrent: pr => facts.get(pr) }, { cap: 2, tickMs: 1000, windowMs: 86_400_000 }).sweep();
    expect(queue.snapshot()).toContain(`1|p0 green-intake head=${head.slice(0, 12)} receipt=1-${head.slice(0, 12)}-fixture`);
    expect(queue.snapshot()).toContain(`2|p1 green-intake head=${head.slice(0, 12)} receipt=2-${head.slice(0, 12)}-fixture`);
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

test('REVIEW-INTER-ROUND-TRIAGE: a capped PR executes its round verdict once per head — prescription row ⊕ card to the actor', async () => {
  const root = mkdtempSync(join(tmpdir(), 'green-intake-'));
  try {
    const dir = join(root, 'GREEN');
    const queue = fileQueueStore(join(root, 'lane.queue'));
    const head = 'c'.repeat(40);
    const receipt = `7-${head.slice(0, 12)}-fixture`;
    const at = Date.UTC(2026, 11, 9);
    writePregateReceipt(join(dir, receipt), { pr: 7, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    utimesSync(join(dir, receipt, 'receipt.json'), at / 1000, at / 1000);
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const limits = { cap: policy.intake.greenReadmitCap!, tickMs: policy.intake.idleSec * 1000, windowMs: policy.train.receiptMaxAgeMin * 60_000 };
    const roundVerdict = {
      pr: 7, head, verdict: 'split' as const, why: 'scope 0 ⊕ edge 1 of 1', findings: [],
      facts: { round: 6, findings: 1, new: 1, resolved: 1, repeated: 0, diffGrowth: null, diffGrown: false, reviewerDrift: false, mainTouchPerFile: null,
        classes: { core: 0, edge: 1, scope: 0, 'over-strict': 0, security4: 0, stale: 0 } },
      prescription: { actor: 'BRD', door: 'child cell', dueMin: 30, due: new Date(at).toISOString(), verify: 'child cell on the board' },
    };
    const pr = { head, state: 'OPEN', draft: false, roundCap: true, roundVerdict };
    const rows: Record<string, unknown>[] = [];
    const cards: [string, string][] = [];
    const ledgerFile = join(root, 'train.jsonl');
    const deps = { dir, queue, ledgerFile, now: () => at, readCurrent: () => pr, facts: async () => new Map([[7, pr]]),
      ledger: (row: Record<string, unknown>) => { rows.push(row); appendFileSync(ledgerFile, `${JSON.stringify(row)}\n`); },
      card: (to: string, text: string) => { cards.push([to, text]); } };
    await createGreenIntake(deps, limits).sweep();
    await createGreenIntake(deps, limits).sweep(); // a restarted intake reads the prescribed head back from the ledger
    expect(queue.snapshot()).toBe('');
    expect(rows.filter(r => r.event === 'train.green-intake-skip').map(r => r.why)).toEqual(['round-cap', 'round-cap']);
    const prescribed = rows.filter(r => r.event === 'train.round-cap-verdict');
    expect(prescribed.map(r => [r.verdict, r.actor, r.head])).toEqual([['split', 'BRD', head.slice(0, 12)]]);
    expect(cards.map(([to]) => to)).toEqual(['BRD']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// SMART-RECEIPT-ONE slice 1 scene — a real git repo ⊕ the real identity door (kit/receipt-identity · live land-review-hold.yaml
// identity policy): ① a GREEN of the pre-merge head is admitted for the main-merge head (own diff unchanged) · ② a head whose own
// diff changed stays «stale-head» · ③ no door port = same-head only (the old behaviour, fail closed).
test('SMART-RECEIPT-ONE: GREEN intake asks the identity door — main-merge head carries, own-diff change stays stale-head', async () => {
  const root = mkdtempSync(join(tmpdir(), 'green-intake-carry-'));
  try {
    const repo = join(root, 'repo');
    const g = (...args: string[]) => {
      const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    spawnSync('git', ['init', '-q', '-b', 'main', repo]);
    g('config', 'user.email', 'sim@example.invalid'); g('config', 'user.name', 'sim'); g('config', 'commit.gpgsign', 'false');
    writeFileSync(join(repo, 'a.txt'), 'main 1\n'); g('add', '.'); g('commit', '-qm', 'main 1');
    g('checkout', '-qb', 'pr');
    writeFileSync(join(repo, 'own.txt'), 'the PR change\n'); g('add', '.'); g('commit', '-qm', 'pr change');
    const receiptHead = g('rev-parse', 'HEAD');
    g('checkout', '-q', 'main');
    writeFileSync(join(repo, 'b.txt'), 'main 2\n'); g('add', '.'); g('commit', '-qm', 'main 2');
    g('checkout', '-q', 'pr'); g('merge', '-q', '--no-edit', 'main');
    const mergedHead = g('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'own.txt'), 'the PR change, edited\n'); g('commit', '-qam', 'own edit');
    const editedHead = g('rev-parse', 'HEAD');
    g('update-ref', 'refs/remotes/origin/main', 'main');

    const policy = loadReceiptIdentityPolicy();
    expect(policy.carry['pregate-green']).toBe(true); // the scene runs on the live policy's switch
    const identity = createReceiptIdentity({ git: gitAt(repo), policy: () => policy });
    const carries: GreenCarries = (_pr, from, to, rec) => identity.carries('pregate-green', from, to, rec);

    const run = async (head: string, port?: GreenCarries) => {
      const dir = join(root, `GREEN-${head.slice(0, 6)}-${port ? 'door' : 'none'}`);
      const file = join(dir, '..', `${head.slice(0, 6)}-${port ? 'door' : 'none'}.queue`);
      const name = `9-${receiptHead.slice(0, 12)}-fixture`;
      writePregateReceipt(join(dir, name), { pr: 9, head: receiptHead, status: 'LIGHT_PASS_NOT_FULL_GATE' });
      const at = Date.UTC(2026, 11, 9);
      utimesSync(join(dir, name, 'receipt.json'), at / 1000, at / 1000);
      const pr = { head, state: 'OPEN', draft: false, roundCap: false };
      const rows: Record<string, unknown>[] = [];
      const queue = fileQueueStore(file);
      await createGreenIntake({ dir, queue, now: () => at, ledger: row => rows.push(row), ledgerFile: join(root, 'train.jsonl'),
        facts: async () => new Map([[9, pr]]), readCurrent: () => pr, ...(port ? { carries: port } : {}) },
      { cap: 3, tickMs: 1000, windowMs: 86_400_000 }).sweep();
      return { queue: queue.snapshot(), rows, name };
    };

    const carried = await run(mergedHead, carries);
    expect(carried.queue).toBe(`9|p1 green-intake head=${receiptHead.slice(0, 12)} receipt=${carried.name}\n`);
    expect(carried.rows.find(r => r.event === 'train.green-intake')).toMatchObject({ carriedTo: mergedHead.slice(0, 12) });
    expect(String(carried.rows.find(r => r.event === 'train.green-intake')?.via)).toMatch(/patch-id|own-change-lines/);

    const edited = await run(editedHead, carries);
    expect(edited.queue).toBe('');
    expect(edited.rows).toContainEqual({ event: 'train.green-intake-skip', pr: 9, why: 'stale-head', identity: 'changed', identityReason: 'PR-own diff changed' });

    const noDoor = await run(mergedHead);
    expect(noDoor.queue).toBe('');
    expect(noDoor.rows).toContainEqual({ event: 'train.green-intake-skip', pr: 9, why: 'stale-head', identity: 'unmeasured', identityReason: 'Identity gate unavailable' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// GREEN-INTAKE-STALE-SEEN scene — 12-10 08:26–09:26Z: #45066 / #45067 were reworked by the repair lane (new heads 4bf2750b / 6192e850)
// while their old GREEN receipts stayed in the window → 33 «stale-head» skips each, every sweep a facts read. After: one skip row per
// receipt, its PR leaves the facts read · the new head's own receipt is admitted as before.
test('GREEN-INTAKE-STALE-SEEN: a receipt for a head the PR left is skipped once, then not read again; the new head boards', async () => {
  const root = mkdtempSync(join(tmpdir(), 'green-intake-stale-'));
  try {
    const dir = join(root, 'GREEN');
    const queue = fileQueueStore(join(root, 'lane.queue'));
    const oldHead = 'ca5ca40bdd9e'.padEnd(40, '0'), newHead = '4bf2750b77b2'.padEnd(40, '1');
    const at = Date.UTC(2026, 11, 10, 8, 26);
    const put = (head: string, t: number) => {
      const name = `45066-${head.slice(0, 12)}-msb1`;
      writePregateReceipt(join(dir, name), { pr: 45066, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
      utimesSync(join(dir, name, 'receipt.json'), t / 1000, t / 1000);
      return name;
    };
    put(oldHead, at);
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const limits = { cap: policy.intake.greenReadmitCap!, tickMs: policy.intake.idleSec * 1000, windowMs: policy.train.receiptMaxAgeMin * 60_000 };
    const pr = { head: newHead, state: 'OPEN', draft: false, roundCap: false };
    const rows: Record<string, unknown>[] = [];
    const reads: number[][] = [];
    let clock = at + 60_000;
    const intake = createGreenIntake({ dir, queue, now: () => clock, ledger: row => rows.push(row), ledgerFile: join(root, 'train.jsonl'),
      carries: () => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' }),
      readCurrent: () => pr, facts: async (prs) => { reads.push([...prs]); return new Map([[45066, pr]]); } }, limits);
    for (let i = 0; i < 5; i++) { await intake.sweep(); clock += 60_000; }
    expect(rows.filter(r => r.event === 'train.green-intake-skip')).toEqual([{ event: 'train.green-intake-skip', pr: 45066, why: 'stale-head', identity: 'changed', identityReason: 'PR-own diff changed' }]);
    expect(reads).toHaveLength(1);
    const fresh = put(newHead, clock - 1000);
    await intake.sweep();
    expect(queue.snapshot()).toBe(`45066|p1 green-intake head=${newHead.slice(0, 12)} receipt=${fresh}\n`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
