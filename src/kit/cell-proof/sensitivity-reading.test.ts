import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../git-fs/smart-run.js';
import type { GoalContract } from '../goal-contract/index.js';
import { sensitivityEvidence, type SensitivityRecord } from './sensitivity-reading.js';

test('evidence is bound to actual changed lines, safe paths, independent conversations and current promise and landings', () => {
  const repo = mkdtempSync(join(tmpdir(), 'sensitivity-'));
  try {
    const git = gitAt(repo);
    const run = (...args: string[]) => { const r = git([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    run('init', '-q'); run('commit', '-q', '--allow-empty', '-m', 'base');
    const line = 'This is an ordinary screen line';
    writeFileSync(join(repo, 'screen.ts'), line + '\n'); run('add', '.'); run('commit', '-qm', 'screen');
    const commit = run('rev-parse', 'HEAD');
    const contract = { core: [{ security4: 'none' }] } as GoalContract;
    const reader = { brain: 'reader', conversation: 'one', verdict: 'not-sensitive' as const, commit, file: 'screen.ts', line };
    const record: SensitivityRecord = { v: 1, kind: 'sensitivity-reading', cell: 'cell', contractHash: 'hash', promiseHash: 'promise', landings: [commit], readers: [reader, { ...reader, conversation: 'two' }] };
    const check = (r: SensitivityRecord, hash = 'hash', landings = [commit]) => sensitivityEvidence(git, 'cell', contract, hash, landings, r);
    expect(check(record)).toBe(true);
    expect(check(record, 'changed')).toBe(false);
    expect(check(record, 'hash', [commit, commit])).toBe(false);
    expect(check({ ...record, readers: [reader, reader] })).toBe(false);
    expect(check({ ...record, readers: [reader, { ...reader, conversation: 'two', verdict: 'cannot-say' }] })).toBe(false);
    expect(check({ ...record, readers: [reader, { ...reader, conversation: 'two', line: 'invented changed line' }] })).toBe(false);
    writeFileSync(join(repo, 'payment.ts'), line + '\n'); run('add', '.'); run('commit', '-qm', 'payment');
    const payment = run('rev-parse', 'HEAD');
    expect(check({ ...record, landings: [payment], readers: record.readers.map(r => ({ ...r, commit: payment, file: 'payment.ts' })) }, 'hash', [payment])).toBe(false);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
