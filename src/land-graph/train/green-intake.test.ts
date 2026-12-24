import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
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

/** FRESH-GREEN-FIRST: the line also says when the check ended (its own expectation is below). */
const untimed = (text: string): string => text.replace(/ green=\d{4}-\d\d-\d\dT\d\d:\d\dZ/gu, '');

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
    expect(readFileSync(env.LAND_TRAIN_QUEUE, 'utf8')).toBe(`1|p1 green-intake head=${head.slice(0, 12)} receipt=${receipt} green=2026-12-07T00:00Z\n`);   // when the check ended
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
    expect(untimed(queue.snapshot())).toBe(`1|p1 green-intake head=${head.slice(0, 12)} receipt=${receipt}\n`);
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
    expect(lines().map(untimed)).toEqual([`7|p1 green-intake head=${head.slice(0, 12)} receipt=7-${head.slice(0, 12)}-r3`]);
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
      const r = spawnSync('git', ['-c', 'commit.gpgSign=false', ...args], { cwd: repo, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    spawnSync('git', ['init', '-q', '-b', 'main', repo]);
    g('config', 'user.email', 'sim@example.invalid'); g('config', 'user.name', 'sim');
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
    expect(untimed(carried.queue)).toBe(`9|p1 green-intake head=${receiptHead.slice(0, 12)} receipt=${carried.name}\n`);
    expect(carried.rows.find(r => r.event === 'train.green-intake')).toMatchObject({ carriedTo: mergedHead.slice(0, 12) });
    expect(String(carried.rows.find(r => r.event === 'train.green-intake')?.via)).toMatch(/patch-id|own-change-lines/);

    const edited = await run(editedHead, carries);
    expect(edited.queue).toBe('');
    expect(edited.rows).toContainEqual(expect.objectContaining({ event: 'train.green-intake-skip', pr: 9, why: 'stale-head', head: editedHead, identity: 'changed', identityReason: 'PR-own diff changed' }));

    const noDoor = await run(mergedHead);
    expect(noDoor.queue).toBe('');
    expect(noDoor.rows).toContainEqual(expect.objectContaining({ event: 'train.green-intake-skip', pr: 9, why: 'stale-head', head: mergedHead, identity: 'unmeasured', identityReason: 'Identity gate unavailable' }));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// GREEN-INTAKE-STALE-SEEN scene — 12-10 08:26–09:26Z: #45066 / #45067 were reworked by the repair lane (new heads 4bf2750b / 6192e850)
// while their old GREEN receipts stayed in the window → 33 «stale-head» skips each, every sweep a facts read. After: one skip row per
// receipt; head probes still run to detect a later change · the new head's own receipt is admitted as before.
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
    expect(rows.filter(r => r.event === 'train.green-intake-skip')).toEqual([expect.objectContaining({ event: 'train.green-intake-skip', pr: 45066, why: 'stale-head', head: newHead, identity: 'changed', identityReason: 'PR-own diff changed' })]);
    expect(reads).toHaveLength(5); // Head probes detect later changes without rereading the receipt.
    const fresh = put(newHead, clock - 1000);
    await intake.sweep();
    expect(untimed(queue.snapshot())).toBe(`45066|p1 green-intake head=${newHead.slice(0, 12)} receipt=${fresh}\n`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('GREEN intake without an identity port does not repeatedly skip the same stale receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'green-intake-no-door-'));
  try {
    const dir = join(root, 'GREEN');
    const oldHead = 'a'.repeat(40), head = 'b'.repeat(40);
    const at = Date.UTC(2026, 11, 10);
    const receipt = join(dir, `45002-${oldHead.slice(0, 12)}-fixture`);
    writePregateReceipt(receipt, { pr: 45002, head: oldHead, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    utimesSync(join(receipt, 'receipt.json'), at / 1000, at / 1000);
    const rows: Record<string, unknown>[] = [];
    let reads = 0;
    const pr = { head, state: 'OPEN', draft: false, roundCap: false };
    const intake = createGreenIntake({ dir, queue: fileQueueStore(join(root, 'queue')), ledgerFile: join(root, 'train.jsonl'),
      ledger: row => rows.push(row), now: () => at, readCurrent: () => pr,
      facts: async () => { reads++; return new Map([[45002, pr]]); } }, { cap: 2, tickMs: 1000, windowMs: 3600000 });
    await intake.sweep();
    await intake.sweep();
    expect(rows.filter(row => row.event === 'train.green-intake-skip' && row.why === 'stale-head')).toHaveLength(1);
    expect(reads).toBe(2); // Facts are probed; the stale receipt itself stays seen.
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('GREEN intake rejudges a stale receipt once when the PR head changes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'green-intake-head-change-'));
  try {
    const dir = join(root, 'GREEN'), old = 'a'.repeat(40), head1 = 'b'.repeat(40), head2 = 'c'.repeat(40);
    const at = Date.UTC(2026, 11, 10), name = `45002-${old.slice(0, 12)}-fixture`;
    writePregateReceipt(join(dir, name), { pr: 45002, head: old, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    utimesSync(join(dir, name, 'receipt.json'), at / 1000, at / 1000);
    const rows: Record<string, unknown>[] = [], checked: string[] = [];
    let head = head1, factsAvailable = true;
    const pr = () => ({ head, state: 'OPEN', draft: false, roundCap: false });
    const intake = createGreenIntake({ dir, queue: fileQueueStore(join(root, 'queue')), ledgerFile: join(root, 'train.jsonl'),
      ledger: row => rows.push(row), now: () => at, readCurrent: pr, facts: async () => factsAvailable ? new Map([[45002, pr()]]) : new Map(),
      carries: (_pr, _from, to) => { checked.push(to); return { same: false, unmeasured: false, reason: 'changed' }; },
    }, { cap: 2, tickMs: 1000, windowMs: 3600000 });
    await intake.sweep();
    await intake.sweep();
    expect(checked).toEqual([head1]);
    factsAvailable = false;
    await intake.sweep();
    expect(checked).toEqual([head1]);
    factsAvailable = true;
    head = head2;
    await intake.sweep();
    await intake.sweep();
    expect(checked).toEqual([head1, head2]);
    head = head1;
    await intake.sweep();
    expect(checked).toEqual([head1, head2]);
    expect(rows.filter(row => row.event === 'train.green-intake-skip' && row.why === 'stale-head')).toHaveLength(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('stale skips are deduplicated by PR head across receipts and restarts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'green-intake-durable-'));
  try {
    const dir = join(root, 'GREEN'), old = 'a'.repeat(40), head = 'b'.repeat(40);
    const at = Date.UTC(2026, 11, 10), ledgerFile = join(root, 'train.jsonl');
    for (const host of ['one', 'two']) {
      const receipt = join(dir, `45002-${old.slice(0, 12)}-${host}`);
      writePregateReceipt(receipt, { pr: 45002, head: old, status: 'LIGHT_PASS_NOT_FULL_GATE' });
      utimesSync(join(receipt, 'receipt.json'), at / 1000, at / 1000);
    }
    const pr = { head, state: 'OPEN', draft: false, roundCap: false };
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const limits = { cap: policy.intake.greenReadmitCap!, tickMs: policy.intake.idleSec * 1000, windowMs: policy.train.receiptMaxAgeMin * 60_000 };
    const boot = () => createGreenIntake({ dir, queue: fileQueueStore(join(root, 'queue')), ledgerFile,
      ledger: row => appendFileSync(ledgerFile, `${JSON.stringify(row)}\n`), now: () => at,
      readCurrent: () => pr, facts: async () => new Map([[45002, pr]]) }, limits);
    await boot().sweep();
    await boot().sweep();
    const rows = readFileSync(ledgerFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.filter(row => row.event === 'train.green-intake-skip' && row.why === 'stale-head')).toHaveLength(1);
    const script = `
      import { createGreenIntake } from ${JSON.stringify(join(import.meta.dir, 'green-intake.ts'))};
      import { fileQueueStore } from ${JSON.stringify(join(import.meta.dir, 'queue.ts'))};
      import { appendFileSync } from 'node:fs';
      const pr = { head: ${JSON.stringify('c'.repeat(40))}, state: 'OPEN', draft: false, roundCap: false };
      const intake = createGreenIntake({ dir: ${JSON.stringify(dir)}, queue: fileQueueStore(${JSON.stringify(join(root, 'queue'))}),
        ledgerFile: ${JSON.stringify(ledgerFile)}, ledger: row => appendFileSync(${JSON.stringify(ledgerFile)}, JSON.stringify(row) + '\\n'),
        now: () => ${at}, readCurrent: () => pr, facts: async () => { await Bun.sleep(50); return new Map([[45002, pr]]); } },
        ${JSON.stringify(limits)});
      await intake.sweep(); await Bun.sleep(50); await intake.sweep();`;
    const workers = [Bun.spawn(['bun', '-e', script], { stdout: 'pipe', stderr: 'pipe' }), Bun.spawn(['bun', '-e', script], { stdout: 'pipe', stderr: 'pipe' })];
    const exits = await Promise.all(workers.map(worker => worker.exited));
    expect(exits).toEqual([0, 0]);
    const after = readFileSync(ledgerFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(after.filter(row => row.why === 'stale-head' && row.head === 'c'.repeat(40))).toHaveLength(1);
    pr.head = 'd'.repeat(40);
    const interrupted = createGreenIntake({ dir, queue: fileQueueStore(join(root, 'queue')), ledgerFile,
      ledger: row => { appendFileSync(ledgerFile, `${JSON.stringify(row)}\n`); throw new Error('cut after append'); },
      now: () => at, readCurrent: () => pr, facts: async () => new Map([[45002, pr]]) }, limits);
    await expect(interrupted.sweep()).rejects.toThrow('cut after append');
    await boot().sweep();
    const recovered = readFileSync(ledgerFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(recovered.filter(row => row.why === 'stale-head' && row.head === 'd'.repeat(40))).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('GREEN intake retries when the configured identity port fails', async () => {
  const root = mkdtempSync(join(tmpdir(), 'green-intake-door-failure-'));
  try {
    const dir = join(root, 'GREEN'), old = 'a'.repeat(40), head = 'b'.repeat(40);
    const at = Date.UTC(2026, 11, 10);
    const receipt = join(dir, `45002-${old.slice(0, 12)}-fixture`);
    writePregateReceipt(receipt, { pr: 45002, head: old, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    utimesSync(join(receipt, 'receipt.json'), at / 1000, at / 1000);
    let reads = 0;
    const pr = { head, state: 'OPEN', draft: false, roundCap: false };
    const intake = createGreenIntake({ dir, queue: fileQueueStore(join(root, 'queue')), ledgerFile: join(root, 'train.jsonl'),
      ledger: () => {}, now: () => at, readCurrent: () => pr, carries: () => { throw new Error('identity unavailable'); },
      facts: async () => { reads++; return new Map([[45002, pr]]); } }, { cap: 2, tickMs: 1000, windowMs: 3600000 });
    await intake.sweep();
    await intake.sweep();
    expect(reads).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// GREEN-INTAKE-NO-STALE-OVERWRITE fixture: a real git repo with three commits H1 < H2 < H3 and the PR ref under refs/land-train.
function staleFixture(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const git = (args: string[], env?: Record<string, string>) => {
    const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} — ${r.stderr}`);
    return r.stdout.trim();
  };
  const repo = join(root, 'repo');
  const dir = join(root, 'GREEN');
  const queue = fileQueueStore(join(root, 'lane.queue'));
  mkdirSync(repo, { recursive: true });
  git(['init', '-q']);
  const ident = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com' };
  const commit = (message: string, when: string) => {
    git(['commit', '--no-gpg-sign', '--allow-empty', '-q', '-m', message], { ...ident, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when });
    return git(['rev-parse', 'HEAD']);
  };
  const h1 = commit('H1', '2026-12-01T00:00:00Z');
  const h2 = commit('H2', '2026-12-02T00:00:00Z');
  const h3 = commit('H3', '2026-12-03T00:00:00Z');
  const at = Date.parse('2026-12-10T00:00:00Z');
  const write = (pr: number, head: string, stamp: number, suffix = 'fixture') => {
    const name = `${pr}-${head.slice(0, 12)}-${suffix}`;
    writePregateReceipt(join(dir, name), { pr, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    utimesSync(join(dir, name, 'receipt.json'), stamp / 1000, stamp / 1000);
    return name;
  };
  return { root, repo, dir, queue, git, h1, h2, h3, at, write };
}

// r1 core 1 (Goodhart): the old proof kept the row only because facts said H2, so the stale-head skip did the work. Here GitHub facts
// and the live recheck both lag at H1 (the receipt head) — decideGreenIntake admits — and only the git-ref recency compare keeps p0/H2.
test('GREEN-INTAKE-NO-STALE-OVERWRITE: lagging facts admit an older-head receipt — the sweep keeps the newer p0 row (stale-overwrite)', async () => {
  const f = staleFixture('green-intake-nostale-');
  try {
    const { greenIntakeCommitTimes } = await import('./live.js');
    f.git(['update-ref', 'refs/land-train/pr-46426', f.h2]);
    const kept = `46426|p0 green-intake head=${f.h2.slice(0, 12)} receipt=46426-${f.h2.slice(0, 12)}-op\n`;
    f.queue.transact(() => kept);
    const staleName = f.write(46426, f.h1, f.at - 60_000);
    const rows: Record<string, unknown>[] = [];
    const facts = new Map([[46426, { head: f.h1, state: 'OPEN', draft: false, roundCap: false }]]);
    const intake = createGreenIntake({
      dir: f.dir, queue: f.queue, ledger: row => rows.push(row), ledgerFile: join(f.root, 'train.jsonl'), now: () => f.at,
      facts: async () => facts, readCurrent: () => facts.get(46426),
      commitTimes: shas => greenIntakeCommitTimes(f.repo, shas, 30_000),
    }, { cap: 2, tickMs: 1000, windowMs: 86_400_000 });
    await intake.sweep();
    expect(f.queue.snapshot()).toBe(kept);
    expect(rows).toContainEqual(expect.objectContaining({ event: 'train.green-intake-skip', pr: 46426, why: 'stale-overwrite' }));
    expect(rows.some(row => row.event === 'train.green-intake' && row.receipt === staleName)).toBe(false);

    // A fresh receipt for a newer head refreshes the row and keeps p0.
    facts.set(46426, { head: f.h3, state: 'OPEN', draft: false, roundCap: false });
    f.git(['update-ref', 'refs/land-train/pr-46426', f.h3]);
    const fresh = f.write(46426, f.h3, f.at - 1000);
    await intake.sweep();
    expect(untimed(f.queue.snapshot())).toBe(`46426|p0 green-intake head=${f.h3.slice(0, 12)} receipt=${fresh}\n`);

    // An absent PR is still added, and a p0 row is not downgraded when the same head is re-admitted as p1.
    const absent = 'ab'.repeat(20);
    f.write(2, absent, f.at - 500);
    const open = new Map<number, { head: string; state: string; draft: boolean; roundCap: boolean }>([
      [2, { head: absent, state: 'OPEN', draft: false, roundCap: false }],
      [46426, { head: f.h3, state: 'OPEN', draft: false, roundCap: false }],
    ]);
    await createGreenIntake({
      dir: f.dir, queue: f.queue, ledger: () => {}, ledgerFile: join(f.root, 'train.jsonl'), now: () => f.at,
      facts: async () => open, readCurrent: pr => open.get(pr),
      commitTimes: shas => greenIntakeCommitTimes(f.repo, shas, 30_000),
    }, { cap: 2, tickMs: 1000, windowMs: 86_400_000 }).sweep();
    const afterAdd = f.queue.snapshot();
    expect(afterAdd).toContain(`2|p1 green-intake head=${absent.slice(0, 12)} receipt=2-${absent.slice(0, 12)}-fixture`);
    expect(afterAdd).toContain(`46426|p0 green-intake head=${f.h3.slice(0, 12)}`);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

// r1 core 2: the PR ref moved H2 → H3 before this process started, so no ref names the 12-char queue token H2 any more. The token is
// resolved against the local objects; the fresh H3 receipt refreshes the row (it used to be retired for good as stale-overwrite).
test('GREEN-INTAKE-NO-STALE-OVERWRITE: a cold sweep resolves a short queue head the PR ref left — the newer receipt refreshes the row', async () => {
  const f = staleFixture('green-intake-nostale-cold-');
  try {
    const { greenIntakeCommitTimes } = await import('./live.js');
    f.git(['update-ref', 'refs/land-train/pr-46426', f.h3]);
    f.queue.transact(() => `46426|p0 green-intake head=${f.h2.slice(0, 12)} receipt=46426-${f.h2.slice(0, 12)}-op\n`);
    const fresh = f.write(46426, f.h3, f.at - 1000);
    const facts = new Map([[46426, { head: f.h3, state: 'OPEN', draft: false, roundCap: false }]]);
    const rows: Record<string, unknown>[] = [];
    await createGreenIntake({
      dir: f.dir, queue: f.queue, ledger: row => rows.push(row), ledgerFile: join(f.root, 'train.jsonl'), now: () => f.at,
      facts: async () => facts, readCurrent: () => facts.get(46426),
      commitTimes: shas => greenIntakeCommitTimes(f.repo, shas, 30_000),
    }, { cap: 2, tickMs: 1000, windowMs: 86_400_000 }).sweep();
    expect(untimed(f.queue.snapshot())).toBe(`46426|p0 green-intake head=${f.h3.slice(0, 12)} receipt=${fresh}\n`);
    expect(rows.some(row => String(row.why ?? '').startsWith('stale-overwrite'))).toBe(false);

    // A queued token that no ref and no local object names is not overwritten — and not retired: the next sweep measures again.
    const gone = `46426|p0 green-intake head=${'de'.repeat(6)} receipt=46426-${'de'.repeat(6)}-op\n`;
    f.queue.transact(() => gone);
    const again: Record<string, unknown>[] = [];
    const intake = createGreenIntake({
      dir: f.dir, queue: f.queue, ledger: row => again.push(row), ledgerFile: join(f.root, 'train2.jsonl'), now: () => f.at,
      facts: async () => facts, readCurrent: () => facts.get(46426),
      commitTimes: shas => greenIntakeCommitTimes(f.repo, shas, 30_000),
    }, { cap: 2, tickMs: 1000, windowMs: 86_400_000 });
    await intake.sweep();
    await intake.sweep();
    expect(f.queue.snapshot()).toBe(gone);
    expect(again.filter(row => row.event === 'train.green-intake-skip' && row.why === 'stale-overwrite-unmeasured')).toHaveLength(2);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

// r1 core 3: a git read that throws, or a map that names neither head, used to return false and let an older receipt overwrite the row.
// Unmeasured now keeps the row and is retried; when the read recovers, the proven-older receipt is skipped as stale-overwrite.
test('GREEN-INTAKE-NO-STALE-OVERWRITE: a failed or empty head-time read keeps the queued row and retries the receipt', async () => {
  const f = staleFixture('green-intake-nostale-fail-');
  try {
    const { greenIntakeCommitTimes } = await import('./live.js');
    f.git(['update-ref', 'refs/land-train/pr-46426', f.h2]);
    const kept = `46426|p0 green-intake head=${f.h2.slice(0, 12)} receipt=46426-${f.h2.slice(0, 12)}-op\n`;
    f.queue.transact(() => kept);
    f.write(46426, f.h1, f.at - 60_000);
    const facts = new Map([[46426, { head: f.h1, state: 'OPEN', draft: false, roundCap: false }]]);
    const rows: Record<string, unknown>[] = [];
    let mode: 'throw' | 'empty' | 'git' = 'throw';
    const intake = createGreenIntake({
      dir: f.dir, queue: f.queue, ledger: row => rows.push(row), ledgerFile: join(f.root, 'train.jsonl'), now: () => f.at,
      facts: async () => facts, readCurrent: () => facts.get(46426),
      commitTimes: shas => {
        if (mode === 'throw') throw new Error('git cat-file timed out');
        if (mode === 'empty') return new Map();
        return greenIntakeCommitTimes(f.repo, shas, 30_000);
      },
    }, { cap: 2, tickMs: 1000, windowMs: 86_400_000 });
    await intake.sweep();
    expect(f.queue.snapshot()).toBe(kept);
    expect(rows).toContainEqual(expect.objectContaining({ event: 'train.green-intake-head-time-unreadable' }));
    mode = 'empty';
    await intake.sweep();
    expect(f.queue.snapshot()).toBe(kept);
    expect(rows.filter(row => row.event === 'train.green-intake-skip' && row.why === 'stale-overwrite-unmeasured')).toHaveLength(2);
    mode = 'git';
    await intake.sweep();
    expect(f.queue.snapshot()).toBe(kept);
    expect(rows).toContainEqual(expect.objectContaining({ event: 'train.green-intake-skip', pr: 46426, why: 'stale-overwrite' }));
    expect(rows.some(row => row.event === 'train.green-intake')).toBe(false);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

// REVIEW-SAME-HEAD-SCOPED-NO-OVERWRITE C2 (12-16 #46741 boarded 01:22:44 with 3 core musts open · #46773 r2 TOCTOU): the intake never
// queues a head whose land admission is review-fail — from the facts, and again under the queue lock right before the row is written.
test('GREEN intake skips an open-must review FAIL head (facts · and a FAIL saved after the facts, read again under the queue lock)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'green-intake-review-fail-'));
  try {
    const dir = join(root, 'GREEN');
    const head = 'c'.repeat(40);
    const at = Date.UTC(2026, 11, 15, 16, 22);
    const why = 'review fail by sim-review-model on this head — blocks until a new PR-own diff clears (or a CROWN/OP waiver) · open core 3: «authz must»';
    for (const pr of [1, 2]) {
      const receipt = `${pr}-${head.slice(0, 12)}-fixture`;
      writePregateReceipt(join(dir, receipt), { pr, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
      utimesSync(join(dir, receipt, 'receipt.json'), at / 1000, at / 1000);
    }
    const run = async (o: { factsFail: boolean; lateFail: boolean }) => {
      const queue = fileQueueStore(join(root, `lane-${o.factsFail}-${o.lateFail}.queue`));
      const rows: Record<string, unknown>[] = [];
      const facts = new Map([1, 2].map(pr => [pr, { head, state: 'OPEN', draft: false, roundCap: false, ...(o.factsFail && pr === 1 ? { reviewFail: why } : {}) }]));
      await createGreenIntake({ dir, queue, ledger: (row: Record<string, unknown>) => { rows.push(row); }, ledgerFile: join(root, 'train.jsonl'), now: () => at,
        facts: async () => facts, readCurrent: pr => facts.get(pr), reviewNow: (pr: number) => ({ reviewFail: o.lateFail && pr === 1 ? why : null, roundCap: false }) },
      { cap: 2, tickMs: 1000, windowMs: 86_400_000 }).sweep();
      return { queue: queue.snapshot(), skips: rows.filter(r => r.event === 'train.green-intake-skip' && r.why === 'review-fail') };
    };
    for (const o of [{ factsFail: true, lateFail: false }, { factsFail: false, lateFail: true }]) {
      const out = await run(o);
      expect(out.queue).not.toContain('1|');
      expect(out.queue).toContain(`2|p1 green-intake head=${head.slice(0, 12)}`);
      expect(out.skips).toHaveLength(1);
      expect(out.skips[0]).toMatchObject({ pr: 1, head: head.slice(0, 12) });
      expect(String(out.skips[0]!.review)).toContain('open core 3');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('GREEN intake reports a title refusal that retires the scanned GREEN and admits a corrected same-head receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'green-intake-title-'));
  try {
    const dir = join(root, 'PREGATE-GREEN');
    const queue = fileQueueStore(join(root, 'lane.queue'));
    const head = 'a'.repeat(40);
    const green = join(dir, '7-aaaaaaaaaaaa-worker');
    const red = join(root, 'PREGATE-RED', `7-aaaaaaaaaaaa-customer-name.${head}`);
    const receipt = { pr: 7, head, host: 'worker', status: 'GATES_PASS_REVIEW_REQUIRED' };
    const current = { head, state: 'OPEN', draft: false, roundCap: false };
    const skips: unknown[] = [];
    let refuse = true;
    writePregateReceipt(green, receipt, receipt);
    const intake = createGreenIntake({
      dir, queue, ledgerFile: join(root, 'train.jsonl'),
      ledger: row => { if (row.event === 'train.green-intake-skip') skips.push(row.why); },
      facts: async () => new Map([[7, current]]),
      readCurrent: () => {
        if (refuse) {
          writePregateReceipt(red, { pr: 7, head, writtenBy: 'launcher', status: 'RED', failure: 'customer-name: title customer #1' });
          rmSync(green, { recursive: true });
        }
        return current;
      },
    }, { cap: 2, tickMs: 1000, windowMs: 86_400_000 });
    await intake.sweep();
    expect(queue.snapshot()).toBe('');
    expect(skips).toEqual(['customer-name']);
    refuse = false;
    rmSync(red, { recursive: true });
    writePregateReceipt(green, receipt, receipt);
    await intake.sweep();
    expect(untimed(queue.snapshot())).toBe('7|p1 green-intake head=aaaaaaaaaaaa receipt=7-aaaaaaaaaaaa-worker\n');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
