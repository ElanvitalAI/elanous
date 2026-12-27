// Done-when: the canonical checklist, writer leases, and block ledger lose only the old claim and RES wait.
// Done-when: a missing seat folder is reported as partial. Retrying the return preserves the current WIP and runner.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stateDirSourceForChild } from '../../../agent/identity-env.js';
import { setElanousConfigDir } from '../../../elanous-config-dir.js';
import { readFacts } from '../../../fed-state/ledger.js';
import { loadHandReleasePolicy, releaseHand } from '../../../kit/hand-release/index.js';
import { liveHandReleaseDeps } from '../../../kit/hand-release/live.js';
import { acquireLease, fileLeaseStore, foldLeases } from '../../../nexus/cell-writer-lease.js';
import { addItem, listChecklist, setWriterIf } from '../../../release-loop/checklist.js';
import { cellBlocksPath, openBlocks, readCellBlockRows, type CellBlockRow } from '../../../steward/space/cell-block.js';
import type { SimWorldScenario } from '../types.js';

const id = 'WORK-RELEASE-RESIDUE-39960';

function replay(root: string) {
  // The subprocess owns both the feature ledger (config override) and every runtime state store (state stamp).
  setElanousConfigDir(root);
  const version = '0.4.7';
  const hand = 'HAND-09';
  const old = 'LAND-REPAIR-39960';
  const current = 'SIM-HAND-HEARTBEAT';
  const coordinator = 'OP';
  const policy = loadHandReleasePolicy();
  const seatDir = join(root, policy.seatsDir, hand);
  const currentDir = join(seatDir, current);
  const at = new Date();

  const leaseStore = fileLeaseStore(join(root, 'nexus', 'cell-writer-leases.jsonl'));
  for (const cell of [old, current]) {
    addItem(version, { id: cell, title: cell, owner: coordinator });
    const writer = setWriterIf(version, cell, { expectedOwner: coordinator, expectedWriter: null, to: hand, actor: coordinator, reason: 'Synthetic assignment' });
    const lease = acquireLease(leaseStore, { version, cell, seat: hand, worktree: join(seatDir, cell), head: 'sim-head', nowMs: at.getTime() });
    if (writer.outcome !== 'swapped' || !lease.ok) throw new Error(`Fixture assignment failed for ${cell}`);
  }

  const blockPath = cellBlocksPath(root);
  mkdirSync(dirname(blockPath), { recursive: true });
  const block: CellBlockRow = { op: 'block', at: at.toISOString(), version, cell: old, by: hand, on: 'RES' };
  appendFileSync(blockPath, `${JSON.stringify(block)}\n`);
  const snapshot = () => {
    const items = listChecklist(version).items;
    const leases = [...foldLeases(leaseStore.read()).values()];
    return {
      old: items.find(item => item.id === old),
      current: items.find(item => item.id === current),
      oldLease: leases.find(lease => lease.cell === old),
      currentLease: leases.find(lease => lease.cell === current),
      block: openBlocks(readCellBlockRows(blockPath), version).get(old),
    };
  };

  const input = { seat: hand, cell: old, event: 'released' } as const;
  const live = liveHandReleaseDeps(policy, { version, boards: [version], seatStateRoot: join(root, 'seat-state') });
  const before = snapshot();
  const partial = releaseHand(input, policy, live);
  const afterPartial = snapshot();

  // The missing folder leaves the ledgers unchanged. Restore the workspace and retry the same cell.
  mkdirSync(currentDir, { recursive: true });
  const dirtyFile = join(currentDir, 'draft.txt');
  writeFileSync(dirtyFile, 'uncommitted heartbeat work\n');
  const runner = { pid: 42, cwd: currentDir };
  let running = true;
  const retry = releaseHand(input, policy, {
    ...live,
    worktrees: () => [{ path: currentDir, branch: current, head: 'sim-head', dirty: true, unpushed: 0, ignored: false }],
    processesUnder: () => [runner],
    stop: () => { running = false; return true; },
    runtimeOf: () => Object.keys(policy.reset)[0],
  });
  const after = snapshot();
  return {
    before, partial, afterPartial, retry, after,
    dirty: readFileSync(dirtyFile, 'utf8'),
    running,
    resets: readFacts().facts.filter(fact => fact.type === 'hand' && fact.state === 'reset-requested'),
    blockRows: readCellBlockRows(blockPath),
  };
}

if (import.meta.main) console.log(JSON.stringify(replay(process.argv[2]!)));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Return the old RES wait and claim while preserving the hand’s heartbeat work',
  async run(ctx) {
    const root = ctx.universeRoot;
    const child = spawnSync(process.execPath, [import.meta.path, root], {
      encoding: 'utf8', timeout: 20_000,
      env: { PATH: process.env.PATH, HOME: root, NODE_ENV: 'production', ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(root) },
    });
    if (child.status !== 0) throw new Error(child.stderr || child.error?.message || 'Isolated replay failed');
    const evidence = JSON.parse(child.stdout) as ReturnType<typeof replay>;
    const { before, partial, afterPartial, retry, after, running, dirty, resets, blockRows } = evidence;
    const missingUnchanged = JSON.stringify(before) === JSON.stringify(afterPartial);
    const currentUnchanged = JSON.stringify([before.current, before.currentLease]) === JSON.stringify([after.current, after.currentLease]);
    ctx.recorder.event('work.residue.readback', {
      before: { writer: before.old?.writer?.seat, leaseOpen: before.oldLease?.endedAt === null, blockOn: before.block?.on },
      after: { writer: after.old?.writer?.seat ?? null, leaseClosed: !!after.oldLease?.endedAt, blockOn: after.block?.on ?? null },
      partial: partial.status, missingSeatFolder: partial.errors.some(error => error.includes('ENOENT')),
      retry: retry.status, missingUnchanged, currentUnchanged, running, dirty, resetRequests: resets.length,
    });
    if (before.block?.on !== 'RES' || !before.old?.writer || !before.oldLease || !before.current?.writer || !before.currentLease ||
        partial.status !== 'partial' || !partial.errors.some(error => error.includes('no seat directory for')) ||
        after.block || after.old?.writer || !after.oldLease?.endedAt || blockRows.at(-1)?.closeStatus !== 'closed-unanswered' ||
        retry.status !== 'done' || !missingUnchanged || !currentUnchanged || !running || dirty !== 'uncommitted heartbeat work\n' || resets.length) {
      return { ok: false, diff: 'Expected old RES block and claim closed, missing seat directory reported, retry idempotent, and current WIP, draft and runner preserved' };
    }
    return { ok: true };
  },
}];
