// FAILED-COPY-GOES-WHEN-HQ-HOLDS-IT: the work copy of a failed body stayed three days on its server, or one day on a spot short of room, and nobody asked
// whether its work was safe elsewhere (12-31: 75 such copies held 51 GB; 99 of 100 next tries start within a day).
// After a day the copy may go when HQ holds all of it: its commit, every uncommitted file and the record of the failure. The server puts the three into ONE
// commit. That commit gets a name HQ's own pull brings along (left-work.ts), and HQ says whether it holds it (kept-at-hq.ts). Just before the removal the
// server builds the commit again from the folder: only the same id counts. Whatever cannot be put into it keeps the copy, also after three days, by name.
// HQ says it with the clean-up, and to rented servers only (host-room.yaml#failed_copies_host).
// NO-FAILED-COPY-GOES-UNASKED (01-01): a server that was not named there removed such a copy by its age alone, after three days or one day on a short spot: on
// that day 56 on six spots were due, and HQ lacked the commit of 34. Now a server HQ answers keeps the old times and asks all the same; the work goes to HQ after
// a day. Only a machine that no HQ answers goes by the time alone.
import { copyFileSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { copyOf, liveGit, LEFT } from './left-work.js';
import { CHECKPOINT_IDENT, loadSpotCheckpointPolicy, type SpotCheckpointPolicy } from './spot-checkpoint.js';
import { FAILED_COPY_ASKS_ENV, FAILED_COPY_ENV, type GcPolicy } from './capsule-workspace-gc.js';
import { opsNumber, policiesDir } from '../kit/ops-values/reader.js';
import { openWorkspaceStore } from './capsule-workspace-store.js';

/** Where the record of the failure lies in the commit. */
export const RECORD = '.failure-record';
const MB = 1_048_576;
/** Made from the commit and the uncommitted files, which are in the commit themselves. */
const FROM_THE_WORK = /^(?:\d{4}-.*\.patch|commits\.bundle|uncommitted\.diff)$/u;
const HALF_DONE = ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'];
const size = (path: string): number => { const s = lstatSync(path, { throwIfNoEntry: false }); return s?.isFile() ? s.size : 0; };

/** The one commit that holds the whole copy, or why there is none. The folder and its own index are only read. */
export async function wholeCopy(o: { tree: string; record: string | undefined; policy: Pick<SpotCheckpointPolicy['capsule'], 'neverCopy'>; maxMb: number; signal: AbortSignal }): Promise<{ commit: string } | { why: string }> {
  const git = liveGit(o.tree, o.signal), dir = mkdtempSync(join(tmpdir(), 'elanous-failed-copy-'));
  try {
    if (realpathSync((await git(['rev-parse', '--show-toplevel'])).replace(/\n$/u, '')) !== realpathSync(o.tree)) return { why: 'not a work copy of its own' };
    const head = (await git(['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
    for (const name of HALF_DONE) if (lstatSync(resolve(o.tree, (await git(['rev-parse', '--git-path', name])).trim()), { throwIfNoEntry: false })) return { why: `half done: ${name}` };
    if ((await git(['ls-files', '-v', '-z'])).split('\0').some(l => /^(?:[a-z]|S) /u.test(l))) return { why: 'git was told not to look at some files' };
    if (!o.record || !lstatSync(join(o.record, 'autopsy.json'), { throwIfNoEntry: false })?.isFile()) return { why: 'no record of the failure' };
    const records = readdirSync(o.record, { withFileTypes: true }).filter(e => !FROM_THE_WORK.test(e.name)), odd = records.find(e => !e.isFile());
    if (odd) return { why: `the record holds more than files: ${odd.name}` };
    // Measured first: a large result must not be written into the repository a second time only to be refused.
    const changed = (await git(['status', '--porcelain', '--no-renames', '--untracked-files=all', '-z'])).split('\0').filter(Boolean).map(l => l.slice(3));
    const mb = [...changed.map(f => join(o.tree, f)), ...records.map(e => join(o.record!, e.name))].reduce((n, f) => n + size(f), 0) / MB;
    if (mb > o.maxMb) return { why: `${Math.ceil(mb)} MB not committed, the limit is ${o.maxMb}` };

    const index = join(dir, 'index'), env = { GIT_INDEX_FILE: index };
    copyFileSync(resolve(o.tree, (await git(['rev-parse', '--git-path', 'index'])).trim()), index);
    await git(['add', '-A'], { env });
    for (const row of (await git(['ls-files', '--stage', '-z'], { env })).split('\0')) if (row.startsWith('160000 ')) {   // not-policy: git's mode for a repository in a repository
      const at = row.slice(row.indexOf('\t') + 1), inner = lstatSync(join(o.tree, at), { throwIfNoEntry: false });
      if (inner && (!inner.isDirectory() || readdirSync(join(o.tree, at)).length)) return { why: `holds another repository: ${at}` };
    }
    for (const e of records) {
      const blob = (await git(['hash-object', '-w', '--no-filters', '--', join(o.record, e.name)])).trim();
      await git(['update-index', '--add', '--cacheinfo', `100644,${blob},${RECORD}/${e.name}`], { env });
    }
    const tree = (await git(['write-tree'], { env })).trim(), date = (await git(['show', '-s', '--format=%ct +0000', head])).trim();
    // The same folder gives the same id at any time.
    const commit = (await git(['commit-tree', tree, '-p', head, '-m', `The copy of a failed body, whole\n\nThe record of the failure is in ${RECORD}.`],
      { env: { ...CHECKPOINT_IDENT, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } })).trim();
    const may = await copyOf(git, commit, o.policy.neverCopy, join(dir, 'reduced'));
    if (!may) return { why: 'no history in common with main' };
    if (may.sha !== commit) return { why: may.without.length ? `never leaves a server: ${may.without.slice(0, 3).join(', ')}` : 'an earlier commit holds a line that looks like a key' };
    return { commit };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Run right before the sweep, in the same process. One copy that cannot be read costs only itself. `undefined` = HQ did not say it. */
export async function failedCopies(o: { stateRoot?: string; now?: number; policy?: SpotCheckpointPolicy; budgetMs?: number } = {}): Promise<GcPolicy['failed']> {
  const said = Number(process.env[FAILED_COPY_ENV]), named = said > 0;
  if (!named && process.env[FAILED_COPY_ASKS_ENV] !== '1') {
    const s = openWorkspaceStore(o.stateRoot);
    try { if (!s.answered()) return undefined; } finally { s.close(); }
  }
  const afterMs = named ? said : opsNumber('capsule-workspace-gc.yaml#short_disk_autopsy_ms');
  const now = o.now ?? Date.now(), policy = o.policy ?? loadSpotCheckpointPolicy(join(policiesDir(), 'spot-checkpoint.yaml')), at = new Map<string, string | null>();
  const limit = Date.now() + (o.budgetMs ?? 120_000); // not-policy: a part of the sweep's own limit; the rest is looked at in the next sweep
  const store = openWorkspaceStore(o.stateRoot);
  try {
    for (const row of store.failed().filter(r => now > r.changedAt + afterMs)) {
      if (Date.now() > limit) break;
      if (row.wholeCopy && !store.holds(row.wholeCopy)) { at.set(row.path, 'waits for HQ to hold it'); continue; }
      if (!lstatSync(row.path, { throwIfNoEntry: false })) { at.set(row.path, null); continue; }
      let r: Awaited<ReturnType<typeof wholeCopy>>;
      try { r = await wholeCopy({ tree: row.path, record: row.autopsyMarker && dirname(row.autopsyMarker), policy: policy.capsule, maxMb: policy.hq.missionCopy.copyMb, signal: AbortSignal.timeout(Math.max(1, limit - Date.now())) }); }
      catch (e) { r = { why: `could not be read: ${String(e instanceof Error ? e.message : e).split('\n')[0]!.slice(0, 160)}` }; }
      if ('why' in r) { store.wholeCopyIs(row.path, undefined); at.set(row.path, r.why); continue; }
      if (store.holds(r.commit)) { at.set(row.path, null); continue; }
      await liveGit(row.path, AbortSignal.timeout(10_000))(['update-ref', `${policy.capsule.refPrefix}${LEFT}${r.commit.slice(0, 12)}`, r.commit]); // not-policy: one name
      store.wholeCopyIs(row.path, r.commit); at.set(row.path, 'waits for HQ to hold it');
    }
  } finally { store.close(); }
  return { ...(named ? { afterMs } : {}), at };
}
