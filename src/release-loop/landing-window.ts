// The live release graph records observations, not a landing gate. Unknown inputs stay unknown.
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mainCommits, mainGit } from '../fed-state/main-landings.js';
import type { RunState } from './release-graph-exec.js';

/** Called under the release tick lock. The incident file is installed atomically and at most once per cut. */
export function recordLandingWindow(root: string, repo: string, state: RunState, now: Date): void {
  if (state.kind === 'rehearsal') return;
  const cut = state.steps.cut;
  if (cut?.status !== 'done') return;
  const start = Date.parse(cut.actualAt ?? cut.endedAt ?? '');
  const pub = state.steps.publish;
  const published = pub?.status === 'done' ? Date.parse(pub.actualAt ?? pub.endedAt ?? '') : null;
  const end = published ?? now.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end > now.getTime()) return;
  const commits = existsSync(repo) ? mainCommits(new Date(start), new Date(end), mainGit(repo)) : null;
  let pending: number | null = null;
  try {
    const tick = JSON.parse(readFileSync(join(root, 'land-graph', 'last-tick.json'), 'utf8')) as { at?: unknown; mode?: unknown; readyNotLanded?: unknown };
    const at = typeof tick.at === 'string' ? Date.parse(tick.at) : NaN;
    if (tick.mode === 'live' && Number.isFinite(at) && at >= start && at <= end && end - at <= 30 * 60_000 && Number.isSafeInteger(tick.readyNotLanded) && (tick.readyNotLanded as number) >= 0) pending = tick.readyNotLanded as number;
  } catch { /* unavailable is not an empty queue */ }
  const dir = join(root, 'release-graph', state.version, 'landing-window');
  mkdirSync(dir, { recursive: true });
  const row = { version: state.version, cutAt: new Date(start).toISOString(), endAt: new Date(end).toISOString(), published: published !== null && !pub?.held,
    landings: commits?.length ?? null, perHour: commits === null ? null : commits.length * 3_600_000 / (end - start), pending,
    // Identification is evidence for a later policy audit, not a compliance verdict. An unavailable Git read stays unknown.
    landedPrs: commits === null ? null : commits.flatMap(c => c.pr === undefined ? [] : [c.pr]),
    unattributedLandings: commits === null ? null : commits.filter(c => c.pr === undefined).length,
    landingDetails: commits === null ? null : commits.map(c => ({ at: c.ts, sha: c.sha, pr: c.pr ?? null })) };
  const temp = join(dir, `${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, `${JSON.stringify(row)}\n`, { flag: 'wx' });
    renameSync(temp, join(dir, 'metric.json'));
  } finally { try { unlinkSync(temp); } catch { /* already renamed */ } }
  if (row.landings !== 0 || pending === null || pending === 0) return;
  // Key by cut timestamp, so retries or concurrent callers cannot duplicate an incident; a new cut can have its own.
  const incident = join(dir, `suspected-freeze-${start}.json`), tmp = join(dir, `${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, `${JSON.stringify({ kind: 'suspected-freeze', ...row })}\n`, { flag: 'wx' });
    try { linkSync(tmp, incident); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  } finally { try { unlinkSync(tmp); } catch { /* preserve original failure */ } }
}
