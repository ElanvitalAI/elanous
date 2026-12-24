import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_HQ_REPO_SEGMENTS } from '../kit/resource-facts/defaults.js';
import { runGitCommand } from '../git-fs/runner.js';
import { loadStageCapacity, tailSince } from '../kit/stage-capacity/live.js';

export const fedGitDir = (): string => process.env.ELANOUS_FED_GIT_DIR || join(homedir(), ...DEFAULT_HQ_REPO_SEGMENTS);
type GitRead = (args: string[]) => { status: number | null; stdout: string };
type Commit = { ts: string; sha: string; pr?: number; title: string; body: string };
export type LandingLanes = Record<'train' | 'fast' | 'individual' | 'force' | 'unknown', number>;

export function mainGit(repo = fedGitDir()): GitRead {
  return args => runGitCommand(repo, args, { timeout: loadStageCapacity().sources.outputTimeoutMs });
}

/** One record per first parent. Neither PR syntax nor receipts decide membership in [start, end). */
export function mainCommits(start: Date, end: Date, run: GitRead = mainGit()): Commit[] | null {
  try {
    const r = run(['log', 'origin/main', '--first-parent', '--since=' + start.toISOString(), '--until=' + end.toISOString(),
      '-z', '--format=%cI%x00%H%x00%s%x00%b']);
    if (r.status !== 0) return null;
    const fields = r.stdout.split('\0');
    if (fields.pop() !== '' || fields.length % 4) return null;
    const commits: Commit[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < fields.length; i += 4) {
      const at = Date.parse(fields[i]!);
      const sha = fields[i + 1]!, title = fields[i + 2]!, body = fields[i + 3]!;
      if (!Number.isFinite(at) || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha) || seen.has(sha)) return null;
      seen.add(sha);
      if (at < start.getTime() || at >= end.getTime()) continue;
      const pr = title.match(/^Merge pull request #(\d+)\b/) ?? title.match(/\(#(\d+)\)\s*$/);
      commits.push({ ts: new Date(at).toISOString(), sha, title, body, ...(pr ? { pr: Number(pr[1]) } : {}) });
    }
    return commits;
  } catch { return null; }
}

export function readMainLandings(root: string, start: Date, end: Date, fallbackRepo?: string) {
  const dir = fedGitDir();
  const commits = mainCommits(start, end, mainGit(process.env.ELANOUS_FED_GIT_DIR || existsSync(dir) ? dir : fallbackRepo));
  if (!commits) return null;
  const bySha = new Map<string, keyof LandingLanes>(), byPr = new Map<number, keyof LandingLanes>();
  const fast = new Set<string>();
  try {
    const bytes = loadStageCapacity(undefined, undefined, root).sources.trainTailBytes;
    const tail = tailSince(join(root, 'land-graph', 'train.jsonl'), bytes, start.getTime());
    for (const r of tail?.rows ?? []) {
      const at = Date.parse(String(r.at));
      if (r.synthetic || typeof r.pr !== 'number' || !Number.isFinite(at) || at > end.getTime()) continue;
      const key = r.pr + '@' + r.head;
      if (r.event === 'train.post-review' || r.event === 'train.post-review-error') fast.add(key);
      if (r.event !== 'train.landed' && r.event !== 'individual.landed') continue;
      const lane = r.pregate === 'post-land' ? 'force' : r.event === 'individual.landed' ? 'individual'
        : fast.has(key) ? 'fast' : 'train';
      if (typeof r.mergeSha === 'string' && r.mergeSha) bySha.set(r.mergeSha, lane);
      else byPr.set(r.pr, lane);
    }
  } catch { /* Missing attribution never invalidates the Git count. */ }
  const landedByLane: LandingLanes = { train: 0, fast: 0, individual: 0, force: 0, unknown: 0 };
  for (const c of commits) {
    const lane = bySha.get(c.sha) ?? (c.pr ? byPr.get(c.pr) : undefined) ?? (/^Land-Path: train\s*$/mi.test(c.body) ? 'train' : 'unknown');
    landedByLane[lane]++;
  }
  return { commits, landed: commits.length, landedByLane };
}
