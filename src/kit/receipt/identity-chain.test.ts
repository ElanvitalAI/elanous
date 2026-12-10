import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt } from '../../git-fs/smart-run.js';
import { createReceiptIdentity, loadReceiptIdentityPolicy } from '../receipt-identity/index.js';
import { appendReceiptRow, readReceiptRows } from './index.js';

test('main-only merges keep the measured own diff through three new heads', () => {
  const repo = mkdtempSync(join(tmpdir(), 'receipt-identity-chain-'));
  const git = (...args: string[]) => {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'sim@example.invalid');
    git('config', 'user.name', 'Sim');
    writeFileSync(join(repo, 'base'), 'base\n');
    git('add', '.'); git('commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    git('checkout', '-qb', 'change');
    writeFileSync(join(repo, 'own'), 'own change\n');
    git('add', '.'); git('commit', '-qm', 'own');
    const identity = createReceiptIdentity({ git: gitAt(repo), policy: loadReceiptIdentityPolicy });
    const first = git('rev-parse', 'HEAD');
    const measured = identity.of(first);
    expect(measured.ok).toBe(true);
    if (!measured.ok) throw new Error(measured.reason);
    const ledger = join(repo, 'state', 'receipts.jsonl');
    const record = (kind: string, head: string, odi: string) => appendReceiptRow(ledger, { kind, goal: 'goal-1', pr: 1, odi, head });
    record('contract', first, measured.patchId);
    record('proof', first, measured.patchId);
    const heads = [first];
    for (let i = 0; i < 3; i++) {
      git('checkout', '-q', 'main');
      writeFileSync(join(repo, `main-${i}`), `main ${i}\n`);
      git('add', `main-${i}`); git('commit', '-qm', `main ${i}`);
      git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
      git('checkout', '-q', 'change');
      git('merge', '--no-edit', '-q', 'main');
      const head = git('rev-parse', 'HEAD');
      heads.push(head);
      const current = identity.of(head);
      expect(current.ok).toBe(true);
      if (!current.ok) throw new Error(current.reason);
      expect(current.patchId).toBe(measured.patchId);
      expect(identity.same(first, head).same).toBe(true);
      record(['pregate', 'review', 'train'][i]!, head, current.patchId);
    }
    record('land', heads[3]!, measured.patchId);
    const rows = readReceiptRows<{ kind: string; goal: string; pr: number; odi: string; head: string; id: string }>(ledger);
    expect(rows.map(row => row.kind)).toEqual(['contract', 'proof', 'pregate', 'review', 'train', 'land']);
    for (const row of rows) {
      expect({ goal: row.goal, pr: row.pr, odi: row.odi }).toEqual({ goal: 'goal-1', pr: 1, odi: measured.patchId });
      expect(row.id).toBe(`${row.kind}:${measured.patchId.slice(0, 8)}:1`);
    }
    expect(new Set(rows.map(row => row.head)).size).toBe(4);
    expect(new Set(heads).size).toBe(4);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
