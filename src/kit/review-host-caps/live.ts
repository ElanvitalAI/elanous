// kit/review-host-caps live ports — the facts the plan reads and the one effect it has (GUARDIAN-KPI-ACT · 12-03).
// Reads: review wait p50 = the stage-slots snapshot (stages.review.kpi.waitP50 · the same source as the guardian KPI) · hosts =
// resource facts' routable hosts for the policy's route_purpose (ncpu · load1) ⊕ the RES host catalog (ramGiB) ⊕ POOL-CAPS
// review_cap (cap in force). Effect: POOL-CAPS review_cap[host] from → to (compare-and-swap · atomic replace) then the existing
// distributor `caps-sync.py --hosts <host>`; a failed distribution puts the old value back (the canonical file never claims a cap
// the host does not have). Never throws.
import { spawnSync } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { loadOfficialReviewCapRange, loadReviewHostCapsPolicy, reviewCapsOf, type ReviewHostCapsPolicy, type ReviewHostIn } from './index.js';

const seatState = (): string => (require('../../loop-agent/bodies/run-lifecycle-shared.js') as typeof import('../../loop-agent/bodies/run-lifecycle-shared.js')).seatStateRoot();
export const resolveSeatPath = (p: string, seat = seatState()): string => p.replace('{seatState}', seat);
const readJson = (p: string): unknown => { try { return JSON.parse(readFileSync(p, 'utf8')) as unknown; } catch { return null; } };

export interface ReviewHostCapsInputs { readonly policy: ReviewHostCapsPolicy; readonly waitP50: number | null; readonly hosts: readonly ReviewHostIn[] }

/** The live inputs · null = the policy is unreadable (no plan this pulse — never a guessed one). */
export function liveReviewHostCapsInputs(stateRoot = elanousStateRoot()): ReviewHostCapsInputs | null {
  let policy: ReviewHostCapsPolicy;
  try { policy = loadReviewHostCapsPolicy(); } catch { return null; }
  const snap = readJson(join(stateRoot, 'loop-agents', 'guardian', 'stage-slots.json')) as { stages?: { review?: { kpi?: { waitP50?: unknown } } } } | null;
  const w = snap?.stages?.review?.kpi?.waitP50;
  const caps = reviewCapsOf(readJson(resolveSeatPath(policy.poolCapsFile))) ?? {};
  let hosts: ReviewHostIn[] = [];
  try {
    const rf = require('../resource-facts/index.js') as typeof import('../resource-facts/index.js');
    const facts = rf.resourceFacts();
    const purpose = rf.isRoutePurpose(policy.routePurpose) ? policy.routePurpose : null;
    const names = purpose ? rf.hostsFor(purpose, { facts }) : [];
    const catalog = (() => {
      try {
        const cap = require('../../res-graphs/capacity.js') as typeof import('../../res-graphs/capacity.js');
        const burst = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
        return cap.loadCatalog(burst.resRoot(seatState()));
      } catch { return []; }
    })();
    hosts = names.map((host) => {
      const f = facts.hosts.find(h => h.host === host); const c = catalog.find(h => h.host === host);
      return { host, ncpu: f?.ncpu ?? c?.cpu ?? null, ramGiB: c?.ramGiB ?? null, load1: f?.load1 ?? c?.load1 ?? null, cap: typeof caps[host] === 'number' ? caps[host]! : null };
    });
  } catch { hosts = []; }
  return { policy, waitP50: typeof w === 'number' && Number.isFinite(w) ? w : null, hosts };
}

/** Raise one host's review cap from → to (compare-and-swap on POOL-CAPS · then caps-sync for that host · revert on failure). */
export function liveSetReviewHostCap(host: string, from: number, to: number, policy: ReviewHostCapsPolicy, deps: { sync?: (host: string) => { rc: number | null; line: string }; gateRange?: { readonly min: number; readonly max: number } } = {}): { ok: boolean; line: string } {
  const gate = deps.gateRange ?? loadOfficialReviewCapRange();
  if (to < gate.min || to > gate.max) return { ok: false, line: `${host} review cap ${to} outside official gate range ${gate.min}..${gate.max}` };
  const file = resolveSeatPath(policy.poolCapsFile);
  const swap = (want: number, put: number): string | null => {
    const doc = readJson(file) as Record<string, unknown> | null;
    const caps = reviewCapsOf(doc);
    if (!doc || !caps) return `${file} 읽기 실패`;
    if (caps[host] !== want) return `${host} cap 이 그새 ${caps[host] ?? '없음'} (기대 ${want}) — 건너뜀`;
    const next = { ...doc, review_cap: { ...(doc.review_cap as Record<string, unknown>), [host]: put } };
    const tmp = `${file}.guardian-${process.pid}`;
    try { writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`); renameSync(tmp, file); return null; } catch (e) { return `쓰기 실패 ${String(e).slice(0, 80)}`; }
  };
  const refused = swap(from, to);
  if (refused) return { ok: false, line: refused };
  const sync = deps.sync ?? ((h: string) => {
    const r = spawnSync('python3', [resolveSeatPath(policy.syncTool), '--hosts', h], { encoding: 'utf8', timeout: policy.syncTimeoutSec * 1000 });
    return { rc: r.status, line: `${String(r.stdout ?? '').trim().split('\n').filter(Boolean).at(0) ?? ''} ${String(r.stderr ?? '').trim().slice(0, 80)}`.trim() };
  });
  const s = (() => { try { return sync(host); } catch (e) { return { rc: null, line: String(e).slice(0, 80) }; } })();
  if (s.rc === 0) return { ok: true, line: `${host} 리뷰 상한 ${from}→${to} (${s.line || 'synced'})` };
  const back = swap(to, from);
  return { ok: false, line: `${host} 배포 실패 rc=${s.rc ?? '?'} ${s.line}${back ? ` · 되돌리기 실패: ${back}` : ' · POOL-CAPS 되돌림'}` };
}
