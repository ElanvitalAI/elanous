// LOOP-TABS-RENAME-NOT-REOPEN (0.4.4) — E4 synthetic count-change test for reconcileLoopTabs.
// Proves that when loop or trigger counts change, the existing list tabs in the declared space
// are renamed in place via `els side rename tab <id> <title>` and their tab IDs remain invariant.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { reconcileLoopTabs, type LoopTabsEls } from './trigger-cli.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from './trigger-registry.js';

const repoRoot = resolve(import.meta.dir, '../..');
const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'loop-tabs-rename-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

interface FakePane {
  tab: string;
  title: string;
  workspace: string;
  address: string;
}

function makeFakeEls(initial: FakePane[]) {
  let panes = initial.map((p) => ({ ...p }));
  let nextTabSeq = 100;
  const calls: string[][] = [];

  const els: LoopTabsEls = (args) => {
    calls.push([...args]);
    if (args[0] === 'ls') {
      return {
        status: 0,
        stdout: JSON.stringify({
          workspaces: [{ id: 'wsup1', name: 'SUP' }, { id: 'wop1', name: 'OP' }],
          panes,
        }),
        stderr: '',
      };
    }
    if (args[0] === 'rename' && args[1] === 'tab') {
      const tabId = args[2]!;
      const newTitle = args[3]!;
      const hit = panes.find((p) => p.tab === tabId);
      if (!hit) return { status: 1, stdout: '', stderr: `unknown tab ${tabId}` };
      hit.title = newTitle;
      return { status: 0, stdout: `els rename: tab ${tabId} renamed to ${newTitle}`, stderr: '' };
    }
    if (args[0] === 'tab' && args[1] === 'close') {
      const tabId = args.at(-1)!;
      panes = panes.filter((p) => p.tab !== tabId);
      return { status: 0, stdout: 'closed', stderr: '' };
    }
    if (args[0] === 'new') {
      const titleIdx = args.indexOf('--title');
      const title = titleIdx >= 0 ? args[titleIdx + 1]! : 'untitled';
      const tab = `tab-new-${nextTabSeq++}`;
      panes.push({ tab, title, workspace: 'SUP', address: `els:wsup1/${tab}/p${nextTabSeq}` });
      return { status: 0, stdout: tab, stderr: '' };
    }
    return { status: 1, stdout: '', stderr: `unsupported args: ${args.join(' ')}` };
  };

  return { els, calls, panes: () => panes.map((p) => ({ ...p })) };
}

test('E4: synthetic loop & trigger count changes keep tab IDs invariant via in-place tab rename (0 close, 0 reopen)', async () => {
  const root = makeTmpDir();
  const stateRoot = join(root, 'state');
  const policyPath = join(root, 'loop-tabs.yaml');
  writeFileSync(policyPath, 'version: 1\ntabs:\n  space: SUP\n', 'utf8');

  // Seed 2 shipped triggers in the registry.
  const db = openTriggerRegistry(stateRoot);
  try {
    registerTrigger(db, readTriggerDecl(join(repoRoot, 'graphs', 'triggers', 'admin-agent.yaml'), repoRoot));
    registerTrigger(db, readTriggerDecl(join(repoRoot, 'graphs', 'triggers', 'autopsy-agent.yaml'), repoRoot));
  } finally {
    db.close();
  }

  // Existing SUP tabs with stale counts (loops=1, triggers=1) and fixed stable tab IDs.
  const fake = makeFakeEls([
    { tab: 'tab-loops-stable', title: '↻ loops (1)', workspace: 'SUP', address: 'els:wsup1/tab-loops-stable/p1' },
    { tab: 'tab-triggers-stable', title: '⏱ triggers (1)', workspace: 'SUP', address: 'els:wsup1/tab-triggers-stable/p2' },
  ]);

  // Pass 1: triggers increased 1 -> 2 and loops increased 1 -> repo agent count -> both tabs rename in place!
  const pass1 = await reconcileLoopTabs(repoRoot, stateRoot, { els: fake.els, policyPath, organViewPolicyPath: null });
  expect(pass1.open).toEqual([]);
  expect(pass1.close).toEqual([]);
  expect(pass1.rename?.length).toBe(2);
  expect(pass1.rename?.find((r) => r.kind === 'loops')?.tab).toBe('tab-loops-stable');
  expect(pass1.rename?.find((r) => r.kind === 'triggers')?.tab).toBe('tab-triggers-stable');
  expect(pass1.rename?.find((r) => r.kind === 'triggers')?.title).toBe('⏱ triggers (2)');

  // Zero tab close / zero new calls; exact `rename tab <id> <title>` calls executed.
  expect(fake.calls.some((c) => c[0] === 'tab' && c[1] === 'close')).toBe(false);
  expect(fake.calls.some((c) => c[0] === 'new')).toBe(false);
  expect(fake.calls.filter((c) => c[0] === 'rename' && c[1] === 'tab').length).toBe(2);
  expect(fake.panes().map((p) => p.tab)).toEqual(['tab-loops-stable', 'tab-triggers-stable']);

  // Pass 2: add a 3rd trigger (triggers 2 -> 3) -> only triggers tab renames in place, tab IDs still unchanged!
  const db2 = openTriggerRegistry(stateRoot);
  try {
    registerTrigger(db2, readTriggerDecl(join(repoRoot, 'graphs', 'triggers', 'board-steward.yaml'), repoRoot));
  } finally {
    db2.close();
  }

  const pass2 = await reconcileLoopTabs(repoRoot, stateRoot, { els: fake.els, policyPath, organViewPolicyPath: null });
  expect(pass2.open).toEqual([]);
  expect(pass2.close).toEqual([]);
  expect(pass2.rename).toEqual([{ tab: 'tab-triggers-stable', kind: 'triggers', count: 3, title: '⏱ triggers (3)' }]);
  expect(fake.panes().map((p) => p.tab)).toEqual(['tab-loops-stable', 'tab-triggers-stable']);
  expect(fake.panes().find((p) => p.tab === 'tab-triggers-stable')?.title).toBe('⏱ triggers (3)');

  // Pass 3: already in sync -> zero renames, zero opens, zero closes!
  const pass3 = await reconcileLoopTabs(repoRoot, stateRoot, { els: fake.els, policyPath, organViewPolicyPath: null });
  expect(pass3.open).toEqual([]);
  expect(pass3.close).toEqual([]);
  expect(pass3.rename).toBeUndefined();
});
