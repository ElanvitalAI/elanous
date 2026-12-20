import { runGitCommand } from '../git-fs/runner.js';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { parse } from 'yaml';
import { releaseLedgerRoot } from '../instance/resolve.js';
import { liveGhGovernorPolicy } from '../kit/gh-governor/index.js';
import { readOpenPrSnapshotFile } from '../kit/gh-governor/open-pr-snapshot.js';
import { resolveLandRepo } from '../land-graph/land-repo.js';
import { PrinciplesRefusedError } from '../kit/principles-lint/live.js';
import { cellRefs } from '../land-graph/cell-link.js';
import { fileQueueStore, landTrainQueuePath, parseQueue } from '../land-graph/train/queue.js';
import { devVersion, recoveredRosterItem, type Checklist, type ChecklistItem } from './checklist.js';
import * as store from './feature-store.js';

function policy() {
  const raw = parse(readFileSync(new URL('../../graphs/policies/roster-reconcile.yaml', import.meta.url), 'utf8'));
  function bounded(key: string, cap: number) {
    if (!Number.isSafeInteger(raw[key])) throw new Error(`Invalid roster policy: ${key}`);
    return Math.min(cap, Math.max(1, raw[key]));
  }
  return { hours: bounded('window_hours', 24 * 365), withdrawals: bounded('max_withdrawals', 100),
    timeout: bounded('git_timeout_ms', 600_000), maxBuffer: bounded('log_mib', 512) * 1024 ** 2 };
}

function sources(repo: string, root: string, since: number, limits: ReturnType<typeof policy>) {
  function git(...args: string[]) {
    const result = runGitCommand(repo, args, { timeout: limits.timeout, maxBuffer: limits.maxBuffer });
    if (result.status !== 0 || result.errorCode) throw new Error(`Git ${args[0]} failed: ${result.errorCode || result.stderr}`);
    return result.stdout.trimEnd();
  }
  git('fetch', '-q', 'origin', 'refs/heads/main:refs/remotes/origin/main');
  const main = git('rev-parse', 'origin/main');
  const shallow = git('rev-parse', '--is-shallow-repository') !== 'false';
  const landed = new Set<number>(), duplicates = new Set<number>();
  const recent = new Map<number, { title: string; body: string }>();
  // Keep old landings for M2/M4 even when they predate the M1 window.
  const log = git('log', '--first-parent', '-z', '--format=%ct%x00%s%x00%b', main).split('\0');
  for (let i = 0; i + 2 < log.length; i += 3) {
    const title = log[i + 1]!;
    const pr = Number((/\(#(\d+)\)$/.exec(title) ?? /^Merge pull request #(\d+)\b/.exec(title))?.[1]);
    if (!pr) continue;
    if (landed.has(pr) && recent.has(pr)) duplicates.add(pr);
    landed.add(pr);
    if (Number(log[i]) * 1000 >= since) recent.set(pr, { title, body: log[i + 2]! });
  }
  const { slug } = resolveLandRepo({ defaultRoot: repo });
  const snap = readOpenPrSnapshotFile(root, { slug, cwd: repo });
  const governor = liveGhGovernorPolicy();
  if (!snap || !governor || snap.skipped?.length || snap.fetchedAt > Date.now()
    || Date.now() - snap.fetchedAt > governor.snapshot.staleMaxSec * 1000
    || snap.prs.some(p => !Number.isSafeInteger(p.number) || typeof p.body !== 'string')) {
    throw new Error('Refresh the shared open PR snapshot before reconciling');
  }
  return { main, shallow, landed, recent, duplicates, open: snap.prs, fetchedAt: snap.fetchedAt };
}

function replace(path: string, text: string) {
  const tmp = path + '.roster-tmp';
  try {
    rmSync(tmp, { force: true });
    writeFileSync(tmp, text, { mode: 0o600, flag: 'wx' });
    renameSync(tmp, path);
  } finally { rmSync(tmp, { force: true }); }
}

// SQLite and the queue are separate stores. Keep an undo record under the train
// locks until COMMIT. After a killed writer the event reason identifies the winner.
interface Undo { version: string; reason: string; before: string; after: string }
function recover(file: string, journal: string) {
  if (!existsSync(journal)) return;
  const undo: Undo = JSON.parse(readFileSync(journal, 'utf8'));
  const committed = store.list(undo.version).history.some(h => h.reason === undo.reason);
  if (!committed) {
    const current = readFileSync(file, 'utf8');
    if (current === undo.after) replace(file, undo.before);
    else if (current !== undo.before) throw new Error(`Queue changed during recovery. Inspect ${journal}`);
  }
  rmSync(journal);
}

export function reconcileRoster(options: { version: string; repo?: string; since?: string }) {
  const { version } = options;
  store.validateVersion(version);
  const limits = policy();
  const since = options.since === undefined ? Date.now() - limits.hours * 3600_000 : Date.parse(options.since);
  if (!Number.isFinite(since)) throw new Error('Invalid landing window');
  const root = releaseLedgerRoot();
  const file = landTrainQueuePath(root);
  const queue = fileQueueStore(file, process.env.LAND_TRAIN_QUEUE_LOCK || undefined);
  const journal = file + '.roster-undo';
  if (existsSync(journal) && !queue.transact(() => { recover(file, journal); return undefined; }))
    throw new Error('Train queue is busy. Retry recovery.');
  const facts = sources(options.repo ?? process.cwd(), root, since, limits);
  const reason = 'roster-reconcile/' + randomUUID();
  const by = process.env.ELANOUS_TRACK || 'cli', at = new Date().toISOString();
  const counts = { M1: 0, M2: 0, M3: 0, M4: 0, M5: 0 };
  const judge = new Set<string>(), human = new Set<string>(), superseded: string[] = [];
  const open = new Set(facts.open.map(p => p.number));
  const locked = queue.transact(() => {
    recover(file, journal);
    const before = queue.snapshot();
    const drop = new Set(parseQueue(before).filter(q => facts.landed.has(q.pr)).map(q => q.pr));
    const after = before.split('\n').filter(line => !drop.has(Number(line.split('|')[0]))).join('\n');
    counts.M4 = drop.size;
    const updates = new Map<string, ChecklistItem>();
    function record(data: Checklist, item: ChecklistItem, field: string, from: unknown, to: unknown) {
      updates.set(item.id, item);
      item.updatedAt = at;
      item.updatedBy = by;
      data.history.push({ id: item.id, at, by, field, from: from ?? null, to, reason, released: data.released, dev: data.dev });
    }
    try {
      store.mutate(version, store.releasedVersion(), devVersion(), (data, others) => {
        if (!data.items.length) throw new Error('Release roster is empty');
        const cells = new Map(data.items.map(i => [i.id, i]));
        function add(id: string, title: string, body: string) {
          const item = recoveredRosterItem(id, title, body, by, at);
          cells.set(id, item);
          data.items.push(item);
          record(data, item, 'add', null, item);
        }
        function append(item: ChecklistItem, line: string) {
          const previous = item.evidence;
          item.evidence = previous ? previous + '\n' + line : line;
          record(data, item, 'evidence', previous, item.evidence);
        }
        for (const [pr, merge] of facts.recent) {
          const refs = cellRefs(merge, data.items);
          for (const id of refs.unknown) if (!others(id).length) human.add(`Unknown landed cell ${id} (#${pr})`);
          for (const { id } of refs.found) {
            const item = cells.get(id)!;
            if (!['red', 'yellow'].includes(item.status) || citations(item).some(c => c.pr === pr)) continue;
            append(item, `#${pr}`);
            judge.add(id);
            counts.M1++;
          }
        }
        const missing: ChecklistItem[] = [];
        for (const item of cells.values()) {
          if (item.status !== 'green' && item.status !== 'done') continue;
          const refs = citations(item);
          if (!refs.length || refs.some(c => facts.landed.has(c.pr))) continue;
          if (/supersed(?:ed|es)|obsolete-closed|재건\s*#|대체\s*PR/i.test(item.evidence!)) {
            superseded.push(item.id);
            continue;
          }
          if (refs.some(c => open.has(c.pr) || (c.explicit && !facts.shallow))) missing.push(item);
          else human.add(`Verify missing PR evidence for ${item.id}`);
        }
        for (const item of missing) {
          if (missing.length > limits.withdrawals) { human.add(`Review mass withdrawal: ${item.id}`); continue; }
          record(data, item, 'status', item.status, 'yellow');
          item.status = 'yellow';
          append(item, `[roster-reconcile M2] No cited PR on main at ${facts.main}`);
          counts.M2++;
        }
        for (const pr of facts.open) {
          if (facts.landed.has(pr.number) || pr.isCrossRepository || (pr.baseRefName && pr.baseRefName !== 'main')) continue;
          for (const id of cellRefs({ title: '', body: pr.body }, []).unknown) {
            if (/^HAND-/.test(id) || cells.has(id)) continue;
            const boards = others(id);
            if (boards.some(b => b.version.localeCompare(version, 'en', { numeric: true }) > 0)) continue;
            if (boards.length) human.add(`Check assignment of ${id} (#${pr.number})`);
            else try {
              add(id, pr.title || id, `Open PR #${pr.number}. Restore the contract before dispatch.`);
              counts.M3++;
            } catch (error) {
              if (!(error instanceof PrinciplesRefusedError)) throw error;
              human.add(`Registration refused for ${id} (#${pr.number}): ${error.message}`);
            }
          }
        }
        counts.M5 = human.size;
        const handoff = 'DR-ROSTER-RECONCILE-M5-' + version;
        const prior = cells.get(handoff);
        if (human.size && !prior) add(handoff, 'Review ambiguous release evidence', [...human].join('\n'));
        else if (human.size && prior?.source === 'roster-reconcile') {
          const extra = [...human].filter(line => !prior.body?.includes(line));
          if (extra.length) {
            const old = prior.body;
            prior.body = [old, ...extra].join('\n');
            record(data, prior, 'body', old, prior.body);
          }
        }
        return updates.size > 0 || drop.size > 0;
      }, stored => {
        const persisted = new Map(stored.items.map(i => [i.id, i]));
        for (const [id, expected] of updates) {
          const item = persisted.get(id);
          if (!item || item.status !== expected.status || item.evidence !== expected.evidence || item.body !== expected.body)
            throw new Error(`Roster verification failed for ${id}`);
        }
        if (!drop.size) return;
        if (updates.size) replace(journal, JSON.stringify({ version, reason, before, after } satisfies Undo));
        replace(file, after);
      });
    } catch (error) {
      recover(file, journal);
      throw error;
    }
    if (updates.size && drop.size) rmSync(journal);
    return undefined;
  });
  if (!locked) throw new Error('Train queue is busy. Retry roster reconciliation.');
  return { version, main: facts.main, snapshot: facts.fetchedAt, by_kind: counts, dup_lands: [...facts.duplicates],
    superseded, judge_requested_m1: [...judge], human_list: [...human] };
}

function citations(item: ChecklistItem) {
  return [...(item.evidence ?? '').matchAll(/(\bpr[:\s]+#?|\bPR#?|\/pull\/|#)(\d+)\b/gi)]
    .map(m => ({ pr: Number(m[2]), explicit: m[1] !== '#' }));
}
