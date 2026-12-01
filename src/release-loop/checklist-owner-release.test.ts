// CELL-OWNER-RELEASE-VERB — empty `--owner ""` refused with guidance · explicit `unassign` / `release` verb clears owner ·
// idempotent repeat release on unassigned cell · write-failure injection preserves existing owner.
import { afterEach, describe, expect, test } from 'bun:test';
import { Command } from 'commander';
import { chmodSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { CliUserError } from '../cli/cli-user-error.js';
import { registerReleaseCommands } from '../cli/release-cli.js';
import { addItem, listChecklist, setItem, setItems, unassignItem } from './checklist.js';

const roots: string[] = [];
function makeUniverse(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cell-owner-release-'));
  roots.push(dir);
  setElanousConfigDir(dir);
  return dir;
}

afterEach(() => {
  resetElanousConfigDir();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('CELL-OWNER-RELEASE-VERB — empty owner refusal and explicit unassign/release verb', () => {
  test('empty --owner "" or whitespace is refused and preserves existing owner, naming unassign and seat veto', async () => {
    makeUniverse();
    const version = '9.9.1';
    addItem(version, { id: 'CELL-A', title: 'Owned cell', owner: 'TC' });

    let caughtEmpty: unknown = null;
    try {
      setItem(version, 'CELL-A', { owner: '' }, 'OP');
    } catch (err) {
      caughtEmpty = err;
    }
    expect(caughtEmpty).toBeInstanceOf(CliUserError);
    expect((caughtEmpty as CliUserError).message).toContain('빈 문자열 --owner');
    expect((caughtEmpty as CliUserError).hint).toContain('release checklist unassign');
    expect((caughtEmpty as CliUserError).hint).toContain('seat veto');
    expect(listChecklist(version).items.find(i => i.id === 'CELL-A')?.owner).toBe('TC');

    expect(() => setItems(version, ['CELL-A'], { owner: '   ' }, 'OP')).toThrow(CliUserError);
    expect(listChecklist(version).items.find(i => i.id === 'CELL-A')?.owner).toBe('TC');

    // CLI path: `release checklist set CELL-A --owner ""` refuses and keeps owner TC.
    const program = new Command();
    registerReleaseCommands(program);
    let cliErr: unknown = null;
    try {
      await program.parseAsync(['release', 'checklist', '--version', version, 'set', 'CELL-A', '--owner', ''], { from: 'user' });
    } catch (err) {
      cliErr = err;
    }
    expect(cliErr).toBeInstanceOf(CliUserError);
    expect(listChecklist(version).items.find(i => i.id === 'CELL-A')?.owner).toBe('TC');
  });

  test('explicit unassign / release verb clears owner and return result agrees with re-read checklist', async () => {
    makeUniverse();
    const version = '9.9.2';
    addItem(version, { id: 'CELL-B', title: 'Owned cell B', owner: 'TC' });
    addItem(version, { id: 'CELL-C', title: 'Owned cell C', owner: 'BRD' });

    // Direct API: unassignItem
    const res = unassignItem(version, 'CELL-B', { actor: 'OP', reason: 'return to board' });
    expect(res.outcome).toBe('unassigned');
    expect(res.previousOwner).toBe('TC');
    expect(res.owner).toBeNull();
    expect(res.checklist.items.find(i => i.id === 'CELL-B')?.owner).toBeUndefined();
    expect(listChecklist(version).items.find(i => i.id === 'CELL-B')?.owner).toBeUndefined();
    expect(res.checklist.history.some(h => h.id === 'CELL-B' && h.field === 'claim' && h.from === 'TC' && h.to === null)).toBe(true);

    // CLI verb alias: `release checklist release CELL-C --json`
    const logs: string[] = [];
    const origLog = console.log;
    const savedExit = process.exitCode;
    console.log = (...args: unknown[]) => { logs.push(args.map(String).join(' ')); };
    try {
      const program = new Command();
      registerReleaseCommands(program);
      await program.parseAsync(['release', 'checklist', '--version', version, '--json', 'release', 'CELL-C', '--reason', 'rebalance'], { from: 'user' });
    } finally {
      console.log = origLog;
      process.exitCode = savedExit ?? 0;
    }
    const parsed = JSON.parse(logs[logs.length - 1]!) as { ok: boolean; outcome: string; previousOwner: string | null; owner: string | null };
    expect(parsed.ok).toBe(true);
    expect(parsed.outcome).toBe('unassigned');
    expect(parsed.previousOwner).toBe('BRD');
    expect(parsed.owner).toBeNull();
    expect(listChecklist(version).items.find(i => i.id === 'CELL-C')?.owner).toBeUndefined();
  });

  test('repeat unassign on already-unassigned cell is an idempotent no-op matching stored owner', () => {
    makeUniverse();
    const version = '9.9.3';
    addItem(version, { id: 'CELL-FREE', title: 'Unassigned cell' });
    const historyBefore = listChecklist(version).history.length;

    const first = unassignItem(version, 'CELL-FREE', { actor: 'OP', reason: 'noop 1' });
    const second = unassignItem(version, 'CELL-FREE', { actor: 'OP', reason: 'noop 2' });
    expect(first.outcome).toBe('already-unassigned');
    expect(first.previousOwner).toBeNull();
    expect(first.owner).toBeNull();
    expect(second.outcome).toBe('already-unassigned');
    expect(second.owner).toBeNull();
    expect(listChecklist(version).items.find(i => i.id === 'CELL-FREE')?.owner).toBeUndefined();
    expect(listChecklist(version).history.length).toBe(historyBefore);
  });

  test('write failure during unassign is observed (throws) and preserves existing owner', () => {
    const dir = makeUniverse();
    const version = '9.9.4';
    addItem(version, { id: 'CELL-FAIL', title: 'Readonly store cell', owner: 'TC' });

    const releaseDir = join(dir, 'release');
    const dbPath = join(releaseDir, 'features.sqlite');
    const walPath = `${dbPath}-wal`;
    const shmPath = `${dbPath}-shm`;
    expect(existsSync(dbPath)).toBe(true);

    chmodSync(dbPath, 0o444);
    if (existsSync(walPath)) chmodSync(walPath, 0o444);
    if (existsSync(shmPath)) chmodSync(shmPath, 0o444);
    chmodSync(releaseDir, 0o555);
    try {
      expect(() => unassignItem(version, 'CELL-FAIL', { actor: 'OP', reason: 'should fail on readonly db' })).toThrow();
    } finally {
      chmodSync(releaseDir, 0o755);
      chmodSync(dbPath, 0o644);
      if (existsSync(walPath)) chmodSync(walPath, 0o644);
      if (existsSync(shmPath)) chmodSync(shmPath, 0o644);
    }

    // Existing owner must still be intact after write failure.
    expect(listChecklist(version).items.find(i => i.id === 'CELL-FAIL')?.owner).toBe('TC');
  });
});
