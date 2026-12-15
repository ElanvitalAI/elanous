import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { loadHandReleasePolicy, releaseHand, type HandReleaseDeps } from '../../../kit/hand-release/index.js';
import { archiveWorktree, findWorktrees, processesUnder, removeLinkedWorktree, stopPid } from '../../../kit/hand-release/live.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'HOT-FILE-SPLIT-LIVE-87B96A';

export function observeHandReleaseSplit(universeRoot: string) {
  const policy = loadHandReleasePolicy();
  const seat = 'SIM-H-RELEASE';
  const seats = join(universeRoot, policy.seatsDir);
  const seatDir = join(seats, seat);
  mkdirSync(seatDir, { recursive: true });
  const unexpected = (): never => { throw new Error('unexpected release side effect'); };
  const deps: HandReleaseDeps = {
    now: () => new Date(0),
    claim: () => null,
    clearWriter: unexpected,
    returnOwner: unexpected,
    heldCells: () => [],
    coordinatorOf: () => 'SIM',
    seatDir: () => seatDir,
    worktrees: dir => findWorktrees(dir, policy.worktreeDepth, seats),
    archive: (wt, branch) => archiveWorktree(wt, branch, `hand-release: kept unsaved work (${branch})`),
    removeWorktree: removeLinkedWorktree,
    processesUnder,
    stop: stopPid,
    unreadMail: () => [],
    forwardMail: unexpected,
    runtimeOf: () => undefined,
    requestReset: unexpected,
    listDir: dir => readdirSync(dir),
    record: () => {},
  };
  const report = releaseHand({ seat, cell: CELL, event: 'released' }, policy, deps);
  const outside = releaseHand({ seat: 'SIM', cell: CELL, event: 'released' }, policy, { ...deps, seatDir: unexpected });

  const source = readFileSync(new URL('../../../kit/hand-release/live.ts', import.meta.url), 'utf8');
  const imports = new Bun.Transpiler({ loader: 'ts' }).scanImports(source).map(item => item.path);
  const responsibilities = ['./worktrees.js', './processes.js'].filter(path => imports.includes(path));
  return { responsibilities, report, outside };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Release an isolated hand through separate worktree and process adapters',
  async run({ universeRoot, recorder }) {
    const { responsibilities, report, outside } = observeHandReleaseSplit(universeRoot);
    const pass = responsibilities.length === 2 && report.status === 'done' &&
      report.worktrees?.length === 0 && report.stopped?.length === 0 &&
      outside.status === 'skipped' && outside.reason === 'SIM is not a shared pool hand';
    const observed = { responsibilities, report, outside };
    recorder.event('done-when', { cell: CELL, pass, ...observed });
    return pass ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
  },
}];
