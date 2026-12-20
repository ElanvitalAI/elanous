// WORK-CLAIM-FREEZE-AUTO-RELEASE — one short, non-blocking lock for CLI changes and the live DSP tick.
// A revision fences a previous freeze's snapshot. Restore and notify while claims are still frozen.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireTickLock } from '../tick-lock/index.js';
import { appendJsonl, writeJsonAtomic } from '../homeostasis/ledger.js';
import { resolveOpsValues, setOpsValue, unsetOpsValue } from '../ops-values/live.js';
import { liveGhGovernorPolicy } from '../gh-governor/index.js';
import { readOpenPrSnapshotFile } from '../gh-governor/open-pr-snapshot.js';
import { liveGhTargetDeps, resolveGhTarget } from '../../steward/space/sources.js';
import { snapshotTargetOf } from './autopark-live.js';
import { rosterPath, type RosterLedger } from './index.js';
import { FREEZE_KEY, liveClaimFreezePolicy } from './claim-freeze-live.js';

const home = (root: string) => join(root, 'steward', 'claim-freeze');
const path = (root: string) => join(home(root), 'state.json');
interface State {
  rev: number;
  roster: RosterLedger | null;
  streak: number;
  max?: number;
  lastTick?: number;
}

function lock(root: string) {
  mkdirSync(home(root), { recursive: true });
  return acquireTickLock(home(root));
}

function validate(roster: RosterLedger): void {
  if (!roster || typeof roster.version !== 'string' || !roster.version.trim() || !Array.isArray(roster.cells)
    || roster.cells.some(c => typeof c !== 'string' || !c.trim())) throw new Error('invalid roster snapshot');
  if (roster.rows !== undefined) roster.rows.forEach(validate);
}

function snapshot(root: string): RosterLedger | null {
  try {
    const roster = JSON.parse(readFileSync(rosterPath(root), 'utf8'));
    validate(roster);
    return roster;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

export async function changeClaimFreeze(root: string, action: 'on' | 'off', by: string, why?: string): Promise<void> {
  const token = lock(root);
  if (token.held) throw new Error('freeze change busy, retry');
  try {
    const active = liveClaimFreezePolicy(root);
    if (!active) throw new Error('freeze policy unreadable');
    if (action === 'on' && active.enabled) return; // never replace the original roster on retry
    const result = action === 'on'
      ? await setOpsValue({ key: FREEZE_KEY.enabled, value: true, by, why: why ?? 'work freeze on — PR repair only (CLI)' }, {
        stateRoot: root,
        beforeSetCommit: rev => writeJsonAtomic(path(root), { rev, roster: snapshot(root), streak: 0 } satisfies State),
      })
      : await unsetOpsValue(FREEZE_KEY.enabled, by, why ?? 'work freeze off (CLI)', { stateRoot: root });
    if (!result.ok) throw new Error(result.error ?? 'refused');
  } finally { token.release(); }
}

function openCount(root: string): number {
  const target = snapshotTargetOf(resolveGhTarget(undefined, liveGhTargetDeps()));
  const snap = readOpenPrSnapshotFile(root, target);
  const policy = liveGhGovernorPolicy();
  const now = Date.now();
  if (!snap || !policy || snap.skipped?.length || snap.fetchedAt > now || now - snap.fetchedAt >= policy.snapshot.ttlSec * 1000)
    throw new Error('open PR snapshot missing, incomplete or stale');
  return snap.prs.length;
}

type Notice = (key: string, body: string) => number | string | null;
export async function tickClaimFreeze(root: string, tick: Date, post: Notice): Promise<void> {
  if (!resolveOpsValues(root).rows.some(r => r.key === FREEZE_KEY.enabled && r.value === true)) return;
  const token = lock(root);
  if (token.held) return;
  const at = tick.toISOString();
  const row = (kind: string, detail: object) => appendJsonl(join(home(root), 'events.jsonl'), { at, kind, ...detail });
  try {
    const policy = liveClaimFreezePolicy(root);
    if (policy?.enabled === false) return;
    const current = resolveOpsValues(root).rows.find(r => r.key === FREEZE_KEY.enabled);
    const state: State = JSON.parse(readFileSync(path(root), 'utf8'));
    if (!current || current.rev !== state.rev || !Number.isSafeInteger(state.streak) || state.streak < 0)
      throw new Error('freeze snapshot mismatch');
    const lastTick = tick.getTime();
    if (state.lastTick !== undefined && lastTick <= state.lastTick) return;
    let open: number;
    try {
      if (!policy?.release) throw new Error('release policy unreadable');
      open = openCount(root);
    } catch (e) {
      writeJsonAtomic(path(root), { ...state, lastTick, streak: 0 });
      throw e;
    }
    const { max, ticks } = policy.release;
    const streak = open > max ? 0 : Math.min(ticks, (state.max === max ? state.streak : 0) + 1);
    writeJsonAtomic(path(root), { ...state, lastTick, streak, max });
    const facts = { rev: state.rev, open, max, streak, ticks };
    row('auto-release-check', facts);
    if (streak < ticks) return;

    const roster = state.roster;
    if (roster !== null) validate(roster);
    const restore = roster && (roster.cells.length || roster.rows?.some(r => r.cells.length));
    if (restore) writeJsonAtomic(rosterPath(root), roster);
    const outcome = restore ? 'roster restored' : 'empty roster snapshot, restore skipped';
    const why = `Work freeze auto-release: ${open} open PRs (≤ ${max} for ${ticks} ticks), ${outcome}`;
    const receipt = post(`claim-freeze:${state.rev}:${lastTick}`, why);
    if (typeof receipt !== 'number' || !Number.isSafeInteger(receipt) || receipt <= 0) throw new Error(`notice failed (${receipt})`);
    const result = await unsetOpsValue(FREEZE_KEY.enabled, 'OP', why, { stateRoot: root, expectedRev: state.rev });
    if (!result.ok) throw new Error(result.error ?? 'release refused');
    row('auto-released', { ...facts, outcome, receipt });
  } catch (e) {
    row('auto-release-held', { reason: String(e) });
  } finally { token.release(); }
}
