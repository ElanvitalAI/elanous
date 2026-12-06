// Kit gh-proxy · the snapshot a `gh pr view` answer may come from (GH-PRVIEW-LOCAL-1206 · 대표 12-06 13:0x «캐시 방식을 잘 활용»).
// Inside ttl → the file as is (fresh). Older → ONE refresh through the shared refresher (open-pr-snapshot.ts lock: one GraphQL
// list for every waiting reader, instead of each reader's own `pr view`). Refresh refused (budget · cooldown) or failed → the file
// up to stale_max_sec, marked stale (local-answer.ts then answers only creation-fixed fields ⊕ the git head).
//
// 세 얼굴: 관측 = governor ledger row l=«local pr view» / «local pr view stale» o=cache / 판단 근거 = gh-governor.yaml
// open_pr_snapshot (ttl_sec · stale_max_sec) / 수복과 인계 = null → the call goes to GitHub through the governor as before.
import { readOpenPrSnapshot, readOpenPrSnapshotFile, sleepSync, type SnapshotDeps } from '../gh-governor/open-pr-snapshot.js';
import type { GovernorDeps } from '../gh-governor/index.js';
import type { LocalViewPrs, ViewPrRow } from './local-answer.js';

export function snapshotViewPrs(gov: Pick<GovernorDeps, 'stateRoot' | 'now' | 'policy'>, run: SnapshotDeps['run'] | null): LocalViewPrs {
  return (cwd, slug) => {
    const s = gov.policy.snapshot;
    const now = gov.now();
    const file = readOpenPrSnapshotFile(gov.stateRoot, { slug });
    const asRows = (prs: readonly unknown[]): readonly ViewPrRow[] => prs as readonly ViewPrRow[];
    if (file && now - file.fetchedAt < s.ttlSec * 1000 && file.fetchedAt <= now + 5_000) return { rows: asRows(file.prs), fresh: true };
    if (run) {
      try {
        const r = readOpenPrSnapshot({ slug, cwd }, { stateRoot: gov.stateRoot, now: gov.now, policy: gov.policy, sleep: sleepSync, run });
        return { rows: asRows(r.prs), fresh: r.source !== 'stale' };
      } catch { /* refused · failed — fall through to the stale file */ }
    }
    return file && now - file.fetchedAt < s.staleMaxSec * 1000 ? { rows: asRows(file.prs), fresh: false } : null;
  };
}
