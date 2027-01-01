import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GhGovernorPolicy } from '../../kit/gh-governor/index.js';
import { assessLocalGitLatest, readPrFromLocalLatest, staleLimitSec, type LocalGitRunner, type SnapshotTarget } from '../../kit/gh-governor/open-pr-snapshot.js';
import { readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { isRepairParkedNote, parseQueue } from './queue.js';

export interface IntakeCanary {
  target: SnapshotTarget;
  policy: GhGovernorPolicy;
  queue: string;
  owner: string;
  git?: LocalGitRunner;
}

interface Incident { level: 'warning' | 'alert'; lastOkAt: number | null }
interface Memory { sha: string | null; active: Incident | null; clearedAt?: number }

/** Observe the same read wall as intake on every tick. The rail probe is diagnostic only, never a rollback smoke. */
export function tickIntakeCanary(c: IntakeCanary, stateRoot: string, now: number, sha: string | null,
  post: (to: string, body: string) => void): void {
  const file = join(stateRoot, 'land-graph', 'train', 'intake-canary.json');
  const memory = readJson<Memory>(file) ?? { sha: null, active: null };
  const { target, policy } = c;
  const fresh = assessLocalGitLatest(stateRoot, target, policy, now);
  const s = fresh.state;
  const lastOkAt = s?.lastOkAt ?? null;
  const age = lastOkAt === null ? null : now - lastOkAt;
  const limit = s && staleLimitSec(s, policy);
  const failed = s?.lastFailure && s.lastFailure.at === s.lastTryAt && s.lastFailure.at > (lastOkAt ?? 0);
  // Intake's own read wall (fetch error · no successful main ref · clock skew) fails closed now, whatever the age says.
  const wall = !fresh.ok && fresh.status !== 'absent' ? fresh.reason : null;
  let level: Incident['level'] | null = null;
  if (wall) level = 'alert';
  else if (age !== null && limit !== null) {
    if (age >= limit * 1000) level = 'alert';
    else if (failed && age >= limit * 1000 / 2) level = 'warning';
  }

  let probe = '';
  if (sha && sha !== memory.sha) {
    const line = existsSync(c.queue) && parseQueue(readFileSync(c.queue, 'utf8')).find(q => !isRepairParkedNote(q.note, now));
    if (line) {
      const read = readPrFromLocalLatest(target, line.pr, {
        stateRoot, policy, now: () => now, repo: s?.repo ?? target.cwd ?? '', onDemandFetch: false,
        ...(c.git ? { git: c.git } : {}),
      });
      const failure = !read.ok ? read.reason : !read.pr ? 'PR unreadable'
        : !read.landed && !s?.prHeads[String(line.pr)] ? 'PR head ref unreadable' : null;
      if (failure) {
        probe = `post-rail ${sha.slice(0, 12)} PR #${line.pr}: ${failure} · `;
        level = 'alert';
      }
    }
    memory.sha = sha;
  }

  const active = memory.active;
  const advanced = active && lastOkAt !== null && (active.lastOkAt === null || lastOkAt > active.lastOkAt);
  if (advanced && fresh.ok) {
    post(c.owner, `[train intake · cleared] local-git-latest lastOkAt=${lastOkAt}`);
    memory.active = null;
    memory.clearedAt = now;
  }
  if (level && (probe || !memory.active || (level === 'alert' && memory.active.level === 'warning'))) {
    post(c.owner, `[train intake · ${level}] ${probe}local-git-latest age=${age === null ? 'unknown' : Math.floor(age / 1000) + 's'}`
      + ` limit=${limit ?? 'unknown'}s lastOkAt=${lastOkAt} failures=${s?.failures ?? 0} reason=${s?.lastFailure?.reason ?? s?.lastError ?? wall ?? 'unknown'}`);
    memory.active = { level, lastOkAt };
  }
  writeJsonAtomic(file, memory);
}
