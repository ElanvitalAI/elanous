// SIM-WORLD smart-merge · WORK-NEXT-STALE-PR-SNAPSHOT-CLAIMABLE-ZERO (P0 · 12-19 15:56 KST): GitHub GraphQL rate-limited, the
// shared open-PR snapshot aged past ttl_sec (60), the bounded work-pull read threw on «stale», wait facts went null and every
// hand got «일감 0» (board 1288 · claimable 0). The scenes drive the real work-pull chain — liveWorkNextContext (test io: a
// synthetic snapshot reader through readWorkPullPrs) → liveWorkNextDeps.waitOf → workNext — with literal expectations.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveWorkNextContext } from '../../../kit/work-pull/board-walk-live.js';
import { readWorkPullPrs, type SnapshotFileLike, type SnapshotReadLike } from '../../../kit/work-pull/stale-pr-facts.js';
import { liveWorkNextDeps, runWorkNextCli } from '../../../steward/space/work-next-cli.js';
import { workNextJsonLine, workPullPrFactsNote } from '../../../kit/work-pull/pr-facts-note.js';
import { workNext } from '../../../steward/space/work-next.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const NOW = Date.parse('2026-12-19T06:56:00Z'); // 15:56 KST — the measured «claimable 0» minute
const UNVERIFIED_MAX_SEC = 21600; // graphs/policies/gh-governor.yaml open_pr_snapshot.work_pull_unverified_max_sec
const LIMIT = 'gh open PRs: open PR snapshot: refresher did not answer within 20s and no snapshot younger than 900s';
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const pr = (n: number, title: string, path: string) => ({
  number: n, headRefOid: `${n}`.padEnd(40, 'a'), headRefName: `HAND-1/${title}`, title, isDraft: false, body: '', updatedAt: '2026-12-19T06:00:00Z',
  files: [{ path }],
});
// #48001 carries cell BUSY (src/kit/busy.ts) · #48002 is an unrelated PR on src/kit/shared.ts (no cell named).
const PRS = [pr(48001, 'BUSY carry', 'src/kit/busy.ts'), pr(48002, 'misc', 'src/kit/shared.ts')];
const cell = (id: string, body: string) => ({ id, title: id, status: 'yellow', updatedAt: '2026-12-19T00:00:00Z', body });
const BUSY = cell('BUSY', '대상 경로: src/kit/busy.ts');
const OVERLAP = cell('OVERLAP', '대상 경로: src/kit/shared.ts');
const FREE = cell('FREE', '대상 경로: src/kit/free.ts');

type Reader = { read: () => SnapshotReadLike; file: SnapshotFileLike | null; repair?: boolean };
function pull(r: Reader, cells: readonly ReturnType<typeof cell>[]) {
  const base = liveWorkNextContext(NOW, {
    readWorkPullPrs: () => readWorkPullPrs({ read: r.read, readFile: () => r.file, now: () => NOW, unverifiedMaxSec: UNVERIFIED_MAX_SEC, ...(r.repair === false ? { repair: false } : {}) }),
    receipts: () => [], verdicts: () => [], lanes: () => undefined, active: () => new Map(),
  });
  const ctx = { ...base, cells: () => cells, parkFacts: () => null };
  const live = liveWorkNextDeps('HAND-1', { version: '9.9.9', ctx });
  const claimed: string[] = [];
  const waits = Object.fromEntries(cells.map((c) => [c.id, live.waitOf!(c)]));
  const result = workNext('HAND-1', { now: live.now, version: live.version, cells: live.cells, waitOf: live.waitOf,
    scopeOf: () => 'TC', isCoordinator: () => false, isJudge: () => false, lastActiveMs: () => undefined,
    swap: (id) => { claimed.push(id); return { outcome: 'swapped' as const }; } });
  return { ctx, waits, code: result.code, claimed };
}

const stale90: Reader = { read: () => ({ prs: PRS, fetchedAt: NOW - 90_000, source: 'stale' }), file: { prs: PRS, fetchedAt: NOW - 90_000 } };
const rateLimited30m: Reader = { read: () => { throw new Error(LIMIT); }, file: { prs: PRS, fetchedAt: NOW - 30 * 60_000 } };

export const workNextStaleSnapshot90sScene: SimWorldScenario = {
  id: 'WORK-NEXT-STALE-SNAPSHOT-90S-CLAIMABLE',
  title: 'A 90 s old snapshot (GraphQL rate-limited) is served: the PR-named cell waits, a free cell is claimed',
  async run() {
    const p = pull(stale90, [BUSY, FREE]);
    if (p.waits.FREE !== null) return fail('free-cell-waits', `FREE wait = ${String(p.waits.FREE)}, want null`);
    if (p.waits.BUSY === null) return fail('pr-cell-claimable', 'BUSY (named by open #48001) read as claimable');
    if (p.code !== 0 || p.claimed.join() !== 'FREE') return fail('claimable-zero', `code ${p.code} claimed [${p.claimed.join()}], want 0 [FREE]`);
    if (p.ctx.prFacts?.()?.mode !== 'stale-served' || p.ctx.prFacts?.()?.ageSec !== 90) return fail('state', JSON.stringify(p.ctx.prFacts?.()));
    return { ok: true };
  },
};

export const workNextStaleSnapshot30mScene: SimWorldScenario = {
  id: 'WORK-NEXT-STALE-SNAPSHOT-30M-OVERLAP-ONLY',
  title: 'Read fails, last file 30 min old = unverified: cells on a listed PR\'s paths wait, a cell off every PR path is claimed',
  async run() {
    const p = pull(rateLimited30m, [BUSY, OVERLAP, FREE]);
    const want = { BUSY: 'not-null', OVERLAP: 'awaiting-verdict', FREE: null };
    if (p.waits.OVERLAP !== want.OVERLAP) return fail('overlap-claimable', `OVERLAP wait = ${String(p.waits.OVERLAP)}, want awaiting-verdict`);
    if (p.waits.BUSY === null) return fail('pr-cell-claimable', 'BUSY read as claimable');
    if (p.waits.FREE !== want.FREE) return fail('free-cell-waits', `FREE wait = ${String(p.waits.FREE)}`);
    if (p.code !== 0 || p.claimed.join() !== 'FREE') return fail('claimable-zero', `code ${p.code} claimed [${p.claimed.join()}], want 0 [FREE]`);
    const s = p.ctx.prFacts?.();
    if (s?.mode !== 'unverified' || s.ageSec !== 1800 || !s.reason?.startsWith('stale-snapshot:')) return fail('state', JSON.stringify(s));
    return { ok: true };
  },
};

export const workNextStaleSnapshotEmptyReasonScene: SimWorldScenario = {
  id: 'WORK-NEXT-STALE-SNAPSHOT-EMPTY-REASON',
  title: 'An empty answer on degraded / unreadable PR facts names the cause and leaves one ledger row for GATE-DESK ⊕ GUARDIAN',
  async run() {
    const root = mkdtempSync(join(tmpdir(), 'wn-stale-'));
    try {
      const p = pull(rateLimited30m, [OVERLAP]);
      if (p.code !== 3) return fail('not-empty', `code ${p.code}`);
      const note = workPullPrFactsNote(p.ctx, 'HAND-1', p.code, root);
      if (note !== `open-PR facts unverified · snapshot age 1800s · stale-snapshot: ${LIMIT}`) return fail('note', String(note));
      const json = JSON.parse(workNextJsonLine({ code: 3 }, note, p.ctx)) as { code: number; prFacts?: { mode?: string; ageSec?: number; note?: string } };
      if (json.code !== 3 || json.prFacts?.mode !== 'unverified' || json.prFacts.ageSec !== 1800 || json.prFacts.note !== note) return fail('json', JSON.stringify(json));
      const tooOld = pull({ read: rateLimited30m.read, file: { prs: PRS, fetchedAt: NOW - (UNVERIFIED_MAX_SEC + 60) * 1000 } }, [FREE]);
      if (tooOld.code !== 3) return fail('too-old-claimed', `code ${tooOld.code} — a file past work_pull_unverified_max_sec must fail closed`);
      const unreadable = workPullPrFactsNote(tooOld.ctx, 'HAND-1', tooOld.code, root);
      if (!unreadable?.startsWith('open-PR facts unreadable')) return fail('unreadable-note', String(unreadable));
      const rows = readFileSync(join(root, 'gh-governor', 'work-pull-pr-facts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { mode: string; to: string[]; ageSec: number | null });
      if (rows.map((r) => r.mode).join() !== 'unverified,unreadable' || rows[0]!.ageSec !== 1800 || rows[0]!.to.join() !== 'GATE-DESK,GUARDIAN') return fail('ledger', JSON.stringify(rows));
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
};

export const workNextStaleSnapshotSkippedScene: SimWorldScenario = {
  id: 'WORK-NEXT-STALE-SNAPSHOT-SKIPPED-FAILS-CLOSED',
  title: 'A fresh but incomplete read (skipped PRs) never falls back to an older complete file — every cell waits, nothing claimed',
  async run() {
    const incomplete: Reader = { read: () => ({ prs: PRS, fetchedAt: NOW - 5_000, source: 'fresh', skipped: [{ number: 48003, reason: 'files unreadable' }] }), file: { prs: PRS, fetchedAt: NOW - 30 * 60_000 } };
    const p = pull(incomplete, [FREE]);
    if (p.waits.FREE !== 'awaiting-verdict' || p.code !== 3 || p.claimed.length) return fail('skipped-fail-open', `FREE ${String(p.waits.FREE)} code ${p.code} claimed [${p.claimed.join()}]`);
    if (p.ctx.prFacts?.() !== null) return fail('state', JSON.stringify(p.ctx.prFacts?.()));
    return { ok: true };
  },
};

export const workNextStaleSnapshotLateWriteScene: SimWorldScenario = {
  id: 'WORK-NEXT-STALE-SNAPSHOT-LATE-REFRESHER-WRITE',
  title: 'A refresher writes the file while the read runs (clock moved 8 s): the fresh file is read, not refused as clock skew',
  async run() {
    let clock = NOW;
    const file: SnapshotFileLike = { prs: PRS, fetchedAt: NOW + 7_000 };
    const got = readWorkPullPrs({ read: () => { clock = NOW + 8_000; throw new Error(LIMIT); }, readFile: () => file, now: () => clock, unverifiedMaxSec: UNVERIFIED_MAX_SEC });
    if (got.state.mode !== 'unverified' || got.state.ageSec !== 1) return fail('late-write-refused', JSON.stringify(got.state));
    return { ok: true };
  },
};

/** RED control: the same 90 s stale snapshot under the pre-fix rule (repair off) = every cell awaiting-verdict · claimable 0. */
export const workNextStaleSnapshotRepairOffScene: SimWorldScenario = {
  id: 'WORK-NEXT-STALE-SNAPSHOT-REPAIR-OFF-RED',
  title: 'Repair off (pre-fix rule): a 90 s stale snapshot nulls the wait facts — every cell awaiting-verdict, 일감 0',
  async run() {
    const p = pull({ ...stale90, repair: false }, [BUSY, FREE]);
    if (p.waits.FREE !== 'awaiting-verdict' || p.code !== 3 || p.claimed.length) return fail('control-not-red', `FREE ${String(p.waits.FREE)} code ${p.code}`);
    return { ok: true };
  },
};

export const workNextStaleSnapshotCliJsonScene: SimWorldScenario = {
  id: 'WORK-NEXT-STALE-SNAPSHOT-CLI-JSON',
  title: 'runWorkNextCli --json reports degraded prFacts (mode, ageSec, reason, note) and records the ledger row',
  async run() {
    const root = mkdtempSync(join(tmpdir(), 'wn-cli-'));
    const prevDir = getElanousConfigDirOverride();
    const prevSource = getElanousConfigDirOverrideSource();
    const prevStateDir = process.env.ELANOUS_STATE_DIR;
    setElanousConfigDir(root);
    process.env.ELANOUS_STATE_DIR = root;
    try {
      const base = liveWorkNextContext(NOW, {
        readWorkPullPrs: () => readWorkPullPrs({ read: rateLimited30m.read, readFile: () => rateLimited30m.file, now: () => NOW, unverifiedMaxSec: UNVERIFIED_MAX_SEC }),
        receipts: () => [], verdicts: () => [], lanes: () => undefined, active: () => new Map(),
      });
      const ctx = { ...base, cells: () => [OVERLAP], parkFacts: () => null };
      const lines: string[] = [];
      const code = await runWorkNextCli({ seat: 'HAND-1', version: '9.9.9', json: true, ctx, write: (line) => lines.push(line) });
      if (code !== 3 || lines.length !== 1) return fail('cli-exit', `code=${code} lines=${lines.length}`);
      const json = JSON.parse(lines[0]!) as { code?: number; prFacts?: { mode?: string; ageSec?: number; reason?: string; note?: string } };
      const wantNote = `open-PR facts unverified · snapshot age 1800s · stale-snapshot: ${LIMIT}`;
      if (json.code !== 3 || json.prFacts?.mode !== 'unverified' || json.prFacts.ageSec !== 1800 || !json.prFacts.reason?.startsWith('stale-snapshot:') || json.prFacts.note !== wantNote) {
        return fail('cli-json', JSON.stringify(json));
      }
      const rows = readFileSync(join(root, 'gh-governor', 'work-pull-pr-facts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { mode: string; ageSec: number | null });
      if (rows.length !== 1 || rows[0]!.mode !== 'unverified' || rows[0]!.ageSec !== 1800) return fail('cli-ledger', JSON.stringify(rows));
      return { ok: true };
    } finally {
      if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = prevStateDir;
      if (prevDir) setElanousConfigDir(prevDir, prevSource ?? 'programmatic');
      else resetElanousConfigDir();
      rmSync(root, { recursive: true, force: true });
    }
  },
};

export const workNextStaleSnapshotScenes: readonly SimWorldScenario[] = [
  workNextStaleSnapshot90sScene, workNextStaleSnapshot30mScene, workNextStaleSnapshotEmptyReasonScene, workNextStaleSnapshotSkippedScene,
  workNextStaleSnapshotLateWriteScene, workNextStaleSnapshotRepairOffScene, workNextStaleSnapshotCliJsonScene,
].map((scene) => ({
  ...scene,
  async run(ctx) {
    const outcome = await scene.run(ctx);
    ctx.recorder.event('smart-merge:work-next-stale-snapshot', { scenario: scene.id, outcome });
    return outcome;
  },
}));
