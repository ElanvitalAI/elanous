import { expect, spyOn, test } from 'bun:test';
import * as fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { regateWorld } from '../../ux-sim/sim-world/land/GOAL-TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY-PROOF.js';
import { resolveCars } from './live.js';

test('train records measured overlap, keeps unknown facts null, and never scans train.jsonl for re-gate rows', async () => {
  const root = mkdtempSync(join(tmpdir(), 'regate-facts-'));
  try {
    const w = await regateWorld(root, 71821);
    const unknown = w.rows.find(r => r.event === 'train.receipt-regate')!;
    expect([unknown.main, unknown.base, unknown.shared]).toEqual([null, null, null]);

    const git = (...args: string[]) => execFileSync('git', ['-C', w.paths.repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.test', ...args], { encoding: 'utf8' }).trim();
    const base = git('rev-parse', 'HEAD^');
    git('checkout', '-qb', 'main-moved', base);
    writeFileSync(join(w.paths.repo, 'b.ts'), 'export const b = 1;\n');
    git('add', 'b.ts'); git('commit', '-qm', 'main change');
    const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
    w.d.receipt = () => ({ dir: join(root, 'receipt'), head: w.head, base, mtimeMs: Date.now() - 1000, host: 'sim', focused: [], rawDir: '', focusedExit: 0 });

    // A large train ledger is deliberately present. The re-gate projection has its own compact file and must not open this one.
    writeFileSync(w.paths.ledgerFile, Buffer.alloc(8 * 1024 * 1024, 10));
    const reads = spyOn(fs, 'readFileSync');
    const rows: Record<string, unknown>[] = [];
    await resolveCars([71821], w.paths, w.d, undefined, () => null, { ledger: row => rows.push(row), rehome: null });
    try {
      expect(reads.mock.calls.some(call => String(call[0]) === w.paths.ledgerFile)).toBe(false);
    } finally { reads.mockRestore(); }

    const request = rows.find(row => row.event === 'train.receipt-regate')!;
    expect(request.main).toBe(main);
    expect(request.base).toBe(base);
    expect(request.shared).toEqual({ files: ['b.ts'], count: 1 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a record of re-gates that cannot be read or written never keeps a pull request from its look', async () => {
  const root = mkdtempSync(join(tmpdir(), 'regate-broken-'));
  try {
    const w = await regateWorld(root, 71822);
    const file = join(w.paths.stateRoot, 'land-graph', 'train-regate.json');
    rmSync(file, { force: true }); mkdirSync(join(file, 'in-the-way'), { recursive: true });
    const rows: Record<string, unknown>[] = [];
    const out = await resolveCars([71822], w.paths, w.d, undefined, () => null, { ledger: row => rows.push(row), rehome: null });
    expect(out.cars.length + out.skipped.length).toBe(1);
    expect(rows.some(row => row.event === 'train.receipt-regate')).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
