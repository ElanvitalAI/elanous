import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  addHostRow,
  appendHostMutation,
  emptyHostLedgerState,
  listHostAuditLines,
  listHostRows,
  readHostLedgerState,
  rmHostRow,
  tagHostRow,
  untagHostRow,
} from './host-ledger.js';

const tempDirs: string[] = [];

function makeTempLedgerPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'host-ledger-test-'));
  tempDirs.push(dir);
  return join(dir, 'host-ledger.jsonl');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('host-ledger pure mutations and audit lines', () => {
  test('add → tag → untag → rm updates row tags purely and emits 4 literal audit lines', () => {
    const s0 = emptyHostLedgerState();

    const r1 = addHostRow(s0, {
      host: 'vm-alpha',
      kind: 'vm',
      tags: ['role:test', 'cloud:aws'],
      by: 'GUARDIAN',
      reason: 'enroll-host',
      at: '2026-12-09T01:00:00.000Z',
    });
    expect(r1.row).toEqual({
      host: 'vm-alpha',
      kind: 'vm',
      state: 'active',
      tags: ['cloud:aws', 'role:test'],
      updatedAt: '2026-12-09T01:00:00.000Z',
      updatedBy: 'GUARDIAN',
    });

    const r2 = tagHostRow(r1.state, {
      host: 'vm-alpha',
      tags: ['billing:spot'],
      by: 'GUARDIAN',
      reason: 'mark-spot',
      at: '2026-12-09T01:01:00.000Z',
    });
    expect(r2.row).toEqual({
      host: 'vm-alpha',
      kind: 'vm',
      state: 'active',
      tags: ['billing:spot', 'cloud:aws', 'role:test'],
      updatedAt: '2026-12-09T01:01:00.000Z',
      updatedBy: 'GUARDIAN',
    });

    const r3 = untagHostRow(r2.state, {
      host: 'vm-alpha',
      tags: ['role:test'],
      by: 'GUARDIAN',
      reason: 'drop-test-role',
      at: '2026-12-09T01:02:00.000Z',
    });
    expect(r3.row).toEqual({
      host: 'vm-alpha',
      kind: 'vm',
      state: 'active',
      tags: ['billing:spot', 'cloud:aws'],
      updatedAt: '2026-12-09T01:02:00.000Z',
      updatedBy: 'GUARDIAN',
    });

    const r4 = rmHostRow(r3.state, {
      host: 'vm-alpha',
      by: 'GUARDIAN',
      reason: 'decommission',
      at: '2026-12-09T01:03:00.000Z',
    });
    expect(r4.row).toEqual({
      host: 'vm-alpha',
      kind: 'vm',
      state: 'removed',
      tags: ['billing:spot', 'cloud:aws'],
      updatedAt: '2026-12-09T01:03:00.000Z',
      updatedBy: 'GUARDIAN',
    });

    // Previous states stayed untouched (pure mutations)
    expect(s0.rows).toEqual({});
    expect(s0.audit).toEqual([]);
    expect(r1.state.rows['vm-alpha']?.tags).toEqual(['cloud:aws', 'role:test']);
    expect(r2.state.rows['vm-alpha']?.tags).toEqual(['billing:spot', 'cloud:aws', 'role:test']);
    expect(r3.state.rows['vm-alpha']?.tags).toEqual(['billing:spot', 'cloud:aws']);
    expect(r4.state.rows['vm-alpha']?.tags).toEqual(['billing:spot', 'cloud:aws']);

    expect(listHostAuditLines(r4.state)).toEqual([
      '[#1] 2026-12-09T01:00:00.000Z GUARDIAN add vm-alpha state=active +[cloud:aws,role:test] -[-] tags=[cloud:aws,role:test] reason=enroll-host',
      '[#2] 2026-12-09T01:01:00.000Z GUARDIAN tag vm-alpha state=active +[billing:spot] -[-] tags=[billing:spot,cloud:aws,role:test] reason=mark-spot',
      '[#3] 2026-12-09T01:02:00.000Z GUARDIAN untag vm-alpha state=active +[-] -[role:test] tags=[billing:spot,cloud:aws] reason=drop-test-role',
      '[#4] 2026-12-09T01:03:00.000Z GUARDIAN rm vm-alpha state=removed +[-] -[-] tags=[billing:spot,cloud:aws] reason=decommission',
    ]);

    expect(listHostRows(r2.state, { tag: 'billing:spot' }).map((row) => row.host)).toEqual(['vm-alpha']);
    expect(listHostRows(r4.state, { tag: 'billing:spot' })).toEqual([]);
    expect(listHostRows(r4.state, { tag: 'billing:spot', includeRemoved: true }).map((row) => row.host)).toEqual(['vm-alpha']);
  });

  test('fails closed on missing, removed, or invalid inputs', () => {
    const s0 = emptyHostLedgerState();
    expect(() => tagHostRow(s0, { host: 'missing-box', tags: ['role:test'] })).toThrow();
    expect(() => untagHostRow(s0, { host: 'missing-box', tags: ['role:test'] })).toThrow();
    expect(() => rmHostRow(s0, { host: 'missing-box' })).toThrow();
    expect(() => addHostRow(s0, { host: '../bad host' })).toThrow();

    const r1 = addHostRow(s0, { host: 'box-01', tags: ['role:hand'] });
    expect(() => tagHostRow(r1.state, { host: 'box-01', tags: [] })).toThrow();
    const r2 = rmHostRow(r1.state, { host: 'box-01' });
    expect(() => tagHostRow(r2.state, { host: 'box-01', tags: ['role:test'] })).toThrow();
    expect(() => rmHostRow(r2.state, { host: 'box-01' })).toThrow();
  });

  test('appendHostMutation persists JSONL audit lines and folds identically on reload', () => {
    const file = makeTempLedgerPath();
    appendHostMutation(file, {
      op: 'add',
      host: 'node-ledger-a',
      tags: ['role:rail'],
      by: 'GUARDIAN',
      reason: 'seed',
      at: '2026-12-09T02:00:00.000Z',
    });
    appendHostMutation(file, {
      op: 'tag',
      host: 'node-ledger-a',
      tags: ['role:rail', 'env:sim'],
      by: 'GUARDIAN',
      reason: 'add-sim-tag',
      at: '2026-12-09T02:01:00.000Z',
    });
    // Idempotent duplicate tag still writes an audit row and folds back cleanly.
    appendHostMutation(file, {
      op: 'tag',
      host: 'node-ledger-a',
      tags: ['env:sim'],
      by: 'GUARDIAN',
      reason: 'repeat-tag',
      at: '2026-12-09T02:02:00.000Z',
    });
    appendHostMutation(file, {
      op: 'untag',
      host: 'node-ledger-a',
      tags: ['role:rail'],
      by: 'GUARDIAN',
      reason: 'drop-rail',
      at: '2026-12-09T02:03:00.000Z',
    });
    appendHostMutation(file, {
      op: 'rm',
      host: 'node-ledger-a',
      by: 'GUARDIAN',
      reason: 'retire',
      at: '2026-12-09T02:04:00.000Z',
    });

    const rawLines = readFileSync(file, 'utf8').trim().split('\n');
    expect(rawLines).toHaveLength(5);

    const folded = readHostLedgerState(file);
    expect(folded.rows['node-ledger-a']).toEqual({
      host: 'node-ledger-a',
      kind: 'host',
      state: 'removed',
      tags: ['env:sim'],
      updatedAt: '2026-12-09T02:04:00.000Z',
      updatedBy: 'GUARDIAN',
    });
    expect(listHostAuditLines(folded)).toEqual([
      '[#1] 2026-12-09T02:00:00.000Z GUARDIAN add node-ledger-a state=active +[role:rail] -[-] tags=[role:rail] reason=seed',
      '[#2] 2026-12-09T02:01:00.000Z GUARDIAN tag node-ledger-a state=active +[env:sim] -[-] tags=[env:sim,role:rail] reason=add-sim-tag',
      '[#3] 2026-12-09T02:02:00.000Z GUARDIAN tag node-ledger-a state=active +[-] -[-] tags=[env:sim,role:rail] reason=repeat-tag',
      '[#4] 2026-12-09T02:03:00.000Z GUARDIAN untag node-ledger-a state=active +[-] -[role:rail] tags=[env:sim] reason=drop-rail',
      '[#5] 2026-12-09T02:04:00.000Z GUARDIAN rm node-ledger-a state=removed +[-] -[-] tags=[env:sim] reason=retire',
    ]);
  });
});
