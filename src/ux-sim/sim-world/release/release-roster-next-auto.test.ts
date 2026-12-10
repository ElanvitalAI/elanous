import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { simCli } from '../../in-process-cli.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRun, markDone, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import { flipBoardAfterPublish } from '../../../release-loop/current-board.js';
import { loadPullPolicy, readRoster, rosterRank, writeRoster } from '../../../kit/work-pull/index.js';
import { workNext, type BoardCell } from '../../../steward/space/work-next.js';
import { addItem, listChecklist, setWriterIf, swapOwnerIf } from '../../../release-loop/checklist.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';

test('publish activates the prepared next roster without losing the current roster', async () => {
  const root = mkdtempSync(join(tmpdir(), 'roster-next-'));
  const current = '0.4.10', next = '0.4.11';
  const now = new Date('2026-12-10T06:00:00Z');
  const planOptions = { instanceRoot: root, repo: root, seatState: root };
  const oldConfig = getElanousConfigDirOverride();
  setElanousConfigDir(root);
  try {
    writeRoster(root, { version: next, cells: ['NEXT-B', 'NEXT-A'], by: 'OP', nowMs: now.getTime() });
    writeRoster(root, { version: current, cells: ['CURRENT'], by: 'OP', nowMs: now.getTime() });
    expect(rosterRank(readRoster(root), current)?.get('CURRENT')).toBe(0);
    createRun(root, { version: current, quick: true, clock: { rehearsalAt: '2026-12-09T06:00:00Z', cutAt: '2026-12-09T12:00:00Z', publishAt: now.toISOString() } }, now, planOptions);
    markDone(root, current, 'publish', 'OP', 'synthetic publish', now, planOptions);
    const deps: ExecDeps = {
      stateRoot: root, planOptions, now: () => now, mode: () => 'shadow',
      probes: {} as ExecDeps['probes'], detect: async () => null, start: () => 1, alive: () => false, post: () => 'fixture',
      flipBoard: (published, input) => {
        const r = flipBoardAfterPublish({ published, to: next, ledgerRoot: root, ...input });
        return { kind: r.kind, current: r.record.current, previous: r.record.previous };
      },
    };
    await tickRelease(current, deps);
    for (const id of ['NEXT-A', 'NEXT-B']) addItem(next, { id, title: id, owner: 'OP', priority: 'P1', doneCriterion: `${id} done` });
    const result = workNext('TC-1', {
      version: next, now: () => Date.now(), cells: () => listChecklist(next).items as unknown as BoardCell[],
      scopeOf: () => 'TC', lastActiveMs: () => Date.now(), isCoordinator: () => true,
      policy: () => loadPullPolicy(), rosterRank: () => rosterRank(readRoster(root), next),
      swap: (id, input) => swapOwnerIf(next, id, input), setWriter: (id, input) => setWriterIf(next, id, input),
    });
    expect(result.code === 0 ? result.cell.id : result.code).toBe('NEXT-B');
    expect(readRoster(root)?.version).toBe(next);
    expect([...rosterRank(readRoster(root), next)!.keys()]).toEqual(['NEXT-B', 'NEXT-A']);
    expect(rosterRank(readRoster(root), current)?.get('CURRENT')).toBe(0);
  } finally {
    if (oldConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(oldConfig);
    rmSync(root, { recursive: true, force: true });
  }
});

test('a graph without a publish receipt does not activate a later roster', async () => {
  const root = mkdtempSync(join(tmpdir(), 'roster-not-published-'));
  const now = new Date('2026-12-10T06:00:00Z');
  const planOptions = { instanceRoot: root, repo: root, seatState: root };
  try {
    writeRoster(root, { version: '0.4.11', cells: ['NEXT'], by: 'OP', nowMs: now.getTime() });
    writeRoster(root, { version: '0.4.10', cells: ['CURRENT'], by: 'OP', nowMs: now.getTime() });
    createRun(root, { version: '0.4.10', quick: true, clock: { rehearsalAt: '2026-12-09T06:00:00Z', cutAt: '2026-12-09T12:00:00Z', publishAt: now.toISOString() } }, now, planOptions);
    let flipped = false;
    await tickRelease('0.4.10', {
      stateRoot: root, planOptions, now: () => now, mode: () => 'shadow', probes: {} as ExecDeps['probes'],
      detect: async () => null, start: () => 1, alive: () => false, post: () => 'fixture',
      flipBoard: () => { flipped = true; return { kind: 'flipped', current: '0.4.11', previous: '0.4.10' }; },
    });
    expect(flipped).toBe(false);
    expect(readRoster(root)?.version).toBe('0.4.10');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('registered scene uses the isolated tree CLI and passes three seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'roster-scene-'));
  try {
    for (const seed of [1, 2, 3]) {
      const runId = `roster-${seed}`;
      const result = await simCli(['--config-dir', root, 'sim', 'world', 'run', 'release', '--only', 'RELEASE-ROSTER-NEXT-AUTO', '--seed', String(seed), '--run-id', runId], {
        mode: 'spawn', stateRoot: root, configRoot: root, env: { HOME: root }, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60000,
      });
      expect({ exitCode: result.exitCode, stderr: result.stderr }).toMatchObject({ exitCode: 0 });
      const summary = JSON.parse(readFileSync(join(root, 'sim-world', runId, 'summary.json'), 'utf8'));
      expect(summary.scenarios.map((row: { verdict: string }) => row.verdict)).toEqual(['pass']);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);
