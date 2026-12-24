import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnElanous } from '../../instance/spawn-elanous.js';
import { debug } from '../../debug/log.js';
import { butlerHome } from '../../judge-butler/memory.js';
import { HQ_REPO_DIR } from '../../release-loop/green-triage.js';
import { judgeCellInput, listChecklist } from '../../release-loop/checklist.js';
import { copiedRows, copiedRowsWhy } from '../goal-contract/copied-rows.js';
import { liveRoom, deskRegistryHosts } from '../gate-desk/live.js';
import { opsNumber } from '../ops-values/reader.js';
import { readTickRecord, startTickWatchdog, writeTickRecord } from '../tick-clock/progress.js';
import { remeasureStale, type RemeasureReport, type RemeasureWanted } from './remeasure.js';
import { undoStoreRoot } from './store.js';

const home = (root: string) => join(butlerHome(root), 'undo-remeasure');
export const liveRemeasureStale = (root: string, repo: string, wanted: RemeasureWanted, limits: Parameters<typeof remeasureStale>[3], ports: Parameters<typeof remeasureStale>[4]) =>
  remeasureStale(root, repo, wanted, limits, { ...ports, undoRoot: undoStoreRoot });
/** The tick only publishes a snapshot and spawns the same side-work door; it does no measurement. */
export function handOffRemeasure(root: string, wanted: RemeasureWanted) {
  const dir = home(root), saved = readTickRecord<RemeasureReport>(join(dir, 'last-tick.json')) ?? null;
  const timeout = readTickRecord<{ at: string; watchdogStartedAt?: number }>(join(dir, 'timeout.json'));
  const last = saved && timeout?.watchdogStartedAt !== undefined && timeout.watchdogStartedAt <= Date.parse(saved.at) && Date.parse(timeout.at) >= Date.parse(saved.at)
    ? { ...saved, error: 'wall timeout', seconds: (Date.parse(timeout.at) - Date.parse(saved.at)) / 1000 } : saved; // unit conversion
  mkdirSync(dir, { recursive: true });
  writeTickRecord(join(dir, 'wanted.json'), wanted);
  try {
    spawnElanous(['loop', 'butler', 'facts', '--undo'], { stateDir: root, detached: true, stdio: 'ignore' }).on('error', e => debug.log('judge-butler', 'undo-reader-start-failed', { error: String(e) })).unref();
    return { last };
  } catch (e) { return { last, startError: String(e) }; }
}
export async function liveRemeasure(root: string) {
  const snapshot = JSON.parse(readFileSync(join(home(root), 'wanted.json'), 'utf8')) as RemeasureWanted;
  if (!snapshot.version) throw new Error('missing collected board version');
  const board = listChecklist(snapshot.version).items, copies = copiedRows(board);
  const wanted = { ...snapshot, cells: snapshot.cells.filter(({ cell }) => {
    const item = board.find(row => row.id === cell.id);
    if (!item || copiedRowsWhy(item, board, copies)) return false;
    const fresh = judgeCellInput(item);
    return JSON.stringify([fresh.status, fresh.title, fresh.doneCriterion, fresh.evidence, fresh.contract]) === JSON.stringify([cell.status, cell.title, cell.doneCriterion, cell.evidence, cell.contract]);
  }) };
  const now = Date.now(), registry = deskRegistryHosts(now);
  // Independent operator-owned remeasurement budgets.
  const limits = { parts: opsNumber('judging.yaml#undo_remeasure.parts_per_run', root), servers: opsNumber('judging.yaml#undo_remeasure.servers', root), timeoutMs: opsNumber('judging.yaml#undo_remeasure.time_limit_sec', root) * 1000 };
  const stop = startTickWatchdog({ file: join(home(root), 'progress.json'), report: join(home(root), 'timeout.json'), startedAt: now, deadlineMs: now + limits.timeoutMs });
  try {
    return await liveRemeasureStale(root, HQ_REPO_DIR, wanted, limits, { hosts: () => liveRoom('test-run', now, root).filter(h => registry.has(h.host) && !h.hq && !h.roles?.includes('hq') && h.free > 0).map(h => h.host) });
  } finally { stop(); }
}
