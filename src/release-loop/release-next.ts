// RELEASE-LINE-SINGLE-SOURCE (0.4.5 P0 · 대표 12-04 17:46 «판을 올리고 나서 다 한 번에 일괄 수정 — 퀵이든 정식이든 매뉴얼이든 분산되어
// 있으면 놓친다»). «Which release comes after <v>» was answered three ways: the dev bump (policy → schedule → +1), the
// publish board flip and the cut rollover (schedule → policy → +1). One answer now, used by all three.
import { isBoardVersion } from './current-board.js';
import { policyNextReleaseVersion } from './release-line-policy.js';
import { nextScheduledVersion } from './working-version.js';

export type NextReleaseSource = 'policy' | 'schedule' | 'patch';

/**
 * The release after `version` (bare x.y.z; a `-dev.0`/`-rc.1` suffix is stripped): ① a declared release-line transition
 * (packs/release-ops/policy.yaml · 0.3.40 → 0.4.1) ② the next release schedule row above it ③ the next patch.
 * `schedules` injects the schedule rows (tests · the dev-bump harness); omitted = the live schedule store (unreadable = none).
 */
export function nextReleaseAfter(version: string, opts: { schedules?: readonly { readonly version: string }[]; ledgerRoot?: string } = {}): { version: string; source: NextReleaseSource } {
  const base = version.trim().replace(/-.*$/u, '');
  const m = /^(\d+)\.(\d+)\.(\d+)$/u.exec(base);
  if (!m || !isBoardVersion(base)) throw new Error(`release line: not an x.y.z version: ${version}`);
  let policy: string | null = null;
  try { policy = policyNextReleaseVersion(base); } catch { policy = null; }
  if (policy) return { version: policy, source: 'policy' };
  const scheduled = nextScheduledVersion(base, opts);
  if (scheduled) return { version: scheduled, source: 'schedule' };
  return { version: `${m[1]}.${m[2]}.${BigInt(m[3]!) + 1n}`, source: 'patch' };
}
