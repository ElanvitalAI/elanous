// CHECKLIST-RESERVE-MARKER — the native reserve field on a checklist cell: set/unset through both `release checklist set`
// entrances and `add --reserve`, persisted in the ledger, shown by list/status, and read by `eln work next` (kit/work-pull
// pullClass) instead of the evidence prefix «[예비 …]» — which stays a LEGACY fallback. Expected values are literals.
import { afterEach, expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { Command } from 'commander';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { addItem, listChecklist, setItem, swapOwnerIf } from './checklist.js';
import { registerReleaseCommands } from '../cli/release-cli.js';
import { registerReleaseChecklistSetCommand } from '../cli/release-checklist-set-cli.js';
import { checklistOutput } from '../cli/release-checklist-read-cli.js';
import { loadPullPolicy, pullClass } from '../kit/work-pull/index.js';
import { workNext, type BoardCell, type WorkNextDeps } from '../steward/space/work-next.js';

const V = '9.9.9';
const dirs: string[] = [];
function ledger(): string { const d = mkdtempSync(join(tmpdir(), 'reserve-marker-')); dirs.push(d); setElanousConfigDir(d); return d; }
afterEach(() => { resetElanousConfigDir(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

async function cli(register: (program: Command) => void, args: string[]): Promise<void> {
  const program = new Command();
  program.exitOverride();
  register(program);
  await program.parseAsync(['release', 'checklist', ...args, '--version', V], { from: 'user' });
}

test('add --reserve stores the mark; set --no-reserve / --reserve flip it in both set entrances; the ledger row persists it', async () => {
  for (const register of [registerReleaseCommands, registerReleaseChecklistSetCommand]) {
    const root = ledger();
    await cli(registerReleaseCommands, ['add', 'SPARE', 'a spare cell', '--reserve', '--kind', 'ops', '--proof-universe', 'test', '--proof-command', 'bun test src/release-loop/checklist-reserve-marker.test.ts']);
    await cli(registerReleaseCommands, ['add', 'PLAIN', 'a roster cell', '--kind', 'ops', '--proof-universe', 'test', '--proof-command', 'bun test src/release-loop/checklist-reserve-marker.test.ts']);
    expect(listChecklist(V).items.map(({ id, reserve }) => ({ id, reserve }))).toEqual([{ id: 'SPARE', reserve: true }, { id: 'PLAIN', reserve: undefined }]);

    await cli(register, ['set', 'SPARE', '--no-reserve']);
    await cli(register, ['set', 'PLAIN', '--reserve']);
    const after = listChecklist(V);
    expect(after.items.map(({ id, reserve }) => ({ id, reserve }))).toEqual([{ id: 'SPARE', reserve: undefined }, { id: 'PLAIN', reserve: true }]);
    expect(after.history.filter((h) => h.field === 'reserve').map(({ id, from, to }) => ({ id, from, to })))
      .toEqual([{ id: 'SPARE', from: true, to: null }, { id: 'PLAIN', from: null, to: true }]);

    const db = new Database(join(root, 'release', 'features.sqlite'), { readonly: true });
    try {
      expect(db.query('SELECT feature_id, reserve FROM assignments WHERE version = ? ORDER BY feature_id').all(V))
        .toEqual([{ feature_id: 'PLAIN', reserve: 1 }, { feature_id: 'SPARE', reserve: null }]);
    } finally { db.close(); }
    resetElanousConfigDir();
  }
});

test('setItem refuses a reserve value other than true/null; addItem refuses one other than true', () => {
  ledger();
  addItem(V, { id: 'X', title: 'x' });
  expect(() => setItem(V, 'X', { reserve: false as unknown as null }, 'OP')).toThrow('예비 표시는 true(부여) 또는 null(해제)이다');
  expect(() => addItem(V, { id: 'Y', title: 'y', reserve: false })).toThrow('예비 표시는 true 이거나 생략한다');
});

test('list shows « · 예비» on a reserve cell; status names the yellow reserve cells', async () => {
  ledger();
  addItem(V, { id: 'SPARE', title: 'spare', reserve: true });
  addItem(V, { id: 'PLAIN', title: 'plain' });
  const saved = { url: process.env.ELANOUS_NEXUS_URL, token: process.env.ELANOUS_NEXUS_TOKEN_FILE };
  delete process.env.ELANOUS_NEXUS_URL; delete process.env.ELANOUS_NEXUS_TOKEN_FILE;
  const lines: string[] = [];
  const log = spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); });
  try {
    await checklistOutput(V, {}, 'list');
    await checklistOutput(V, {}, 'status');
  } finally {
    log.mockRestore();
    if (saved.url !== undefined) process.env.ELANOUS_NEXUS_URL = saved.url;
    if (saved.token !== undefined) process.env.ELANOUS_NEXUS_TOKEN_FILE = saved.token;
  }
  expect(lines).toContain('🟡 SPARE spare · 예비');
  expect(lines).toContain('🟡 PLAIN plain');
  expect(lines).toContain('예비 칸(🟡): SPARE');
});

test('pullClass: native field → reserve · legacy «[예비 …]» evidence still reserve · P2 without a mark is roster · «[WIP 잔류 …]» wins', () => {
  const p = loadPullPolicy();
  expect(pullClass({ reserve: true, evidence: 'roster work' }, p)).toBe('reserve');
  expect(pullClass({ evidence: '[예비 0.4.5] spare' }, p)).toBe('reserve');
  expect(pullClass('[예비 0.4.5] spare', p)).toBe('reserve');
  expect(pullClass({ evidenceHead: '[예비 0.4.5] spare' }, p)).toBe('reserve');
  expect(pullClass({ priority: 'P2', evidence: 'P2 · not marked' } as { evidence: string }, p)).toBe('roster');
  expect(pullClass({ reserve: true, evidence: '[WIP 잔류 0.4.5] finish via its PR' }, p)).toBe('never');
  expect(pullClass(undefined, p)).toBe('roster');
});

test('work next: roster (even P2) first; reserve (native or legacy) only when no roster cell is claimable', () => {
  ledger();
  addItem(V, { id: 'R-P2', title: 'roster P2', priority: 'P2' });
  addItem(V, { id: 'V-NATIVE', title: 'native reserve', priority: 'P0', reserve: true });
  addItem(V, { id: 'V-OLD', title: 'legacy reserve', priority: 'P1' });
  setItem(V, 'V-OLD', { evidence: '[예비 0.4.5] spare' }, 'OP');
  const rows: Record<string, unknown>[] = [];
  const scope: Record<string, string> = { 'TC-1': 'TC', 'TC-2': 'TC', 'TC-3': 'TC', 'TC-4': 'TC' };
  const deps: WorkNextDeps = {
    now: () => Date.now(), version: V,
    cells: () => listChecklist(V).items as readonly BoardCell[],
    scopeOf: (s) => scope[s] ?? 'OP',
    lastActiveMs: () => undefined,
    swap: (id, input) => swapOwnerIf(V, id, input),
    record: (row) => { rows.push(row); },
    policy: () => loadPullPolicy(),
  };
  const got = ['TC-1', 'TC-2', 'TC-3', 'TC-4'].map((seat) => { const r = workNext(seat, deps); return r.code === 0 ? r.cell.id : `code ${r.code}`; });
  expect(got).toEqual(['R-P2', 'V-NATIVE', 'V-OLD', 'code 3']);
  const claimed = rows.filter((r) => r.outcome === 'claimed').map(({ cell, class: cls, reserveHeld }) => ({ cell, cls, reserveHeld }));
  expect(claimed).toEqual([
    { cell: 'R-P2', cls: 'roster', reserveHeld: 2 },
    { cell: 'V-NATIVE', cls: 'reserve', reserveHeld: undefined },
    { cell: 'V-OLD', cls: 'reserve', reserveHeld: undefined },
  ]);
});
