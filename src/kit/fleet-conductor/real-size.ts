// A-PR-IS-MEASURED-AGAINST-MAIN — how many files a pull request really changes.
// GitHub's `changed_files` goes on counting from the old base after a repair has merged main: on 12-31 it said 1,700 to 23,330 files for eight
// pull requests that changed 4 to 21, and 29 finished repairs were thrown away as «oversized-pr». Over the cap, HQ compares exactly this head with main itself.
import { repairPrOf } from './index.js';
import { event, type ConductorDeps, type GoalRow, type Ledger } from './graph-nodes.js';
import type { GatewayRepair } from './spot-repair.js';

type Facts = ((target: GatewayRepair) => { readonly files: readonly string[] } | null) | undefined;
type Seen = { readonly state?: string; readonly head: string; readonly branch?: string; readonly changedFiles?: number };

/** null = nobody could read it, which is never «small» and never «too big». */
export const filesAgainstMain = (ask: Facts, target: GatewayRepair | null): number | null => {
  if (!ask || !target) return null;
  try { const files = ask(target)?.files; return files ? new Set(files).size : null; } catch { return null; }
};

export type SizeRefusal = { readonly why: string; readonly cls: 'oversized-pr' | 'unmeasured-pr'; readonly files: number | null };

/** Why a finished pull request is refused for its size, or null. A change nobody could measure is refused too, in its own words. */
export function sizeRefusal(d: Pick<ConductorDeps, 'policy' | 'ports'>, pr: number, view: Seen | null): SizeRefusal | null {
  const cap = d.policy.foreignPr.fileCap;
  if (view?.changedFiles === undefined || view.changedFiles <= cap || view.state === 'MERGED') return null;   // what landed is not refused any more
  const files = filesAgainstMain(d.ports.repairFacts, view.branch ? { pr, branch: view.branch, head: view.head } : null);
  if (files === null) return { cls: 'unmeasured-pr', files, why: `unmeasured-pr: #${pr} could not be compared with main at ${view.head.slice(0, 12)} (GitHub says ${view.changedFiles} files, cap ${cap})` };
  return files > cap ? { cls: 'oversized-pr', files, why: `oversized-pr: #${pr} changes ${files} files (cap ${cap})` } : null;
}

const REFUSED = /^(?:oversized|unmeasured)-pr: #(\d+) /;
const ENDED = new Set<GoalRow['status']>(['verified', 'autopsy', 'card', 'carded', 'failed']);
const PER_ROUND = 5;   // not-policy: about two seconds of git for each, asked once for each head and before the turn

/** The pull request of a repair that ended with a size refusal and has not begun again. */
function refusedRepair(d: ConductorDeps, l: Ledger, g: GoalRow): { pr: number; from: string } | null {
  const pr = Number(REFUSED.exec(g.summary ?? '')?.[1]), from = l.batches[g.batch ?? '']?.repairHeads?.[g.id];
  return pr && from && !g.repairCheck && ENDED.has(g.status) && repairPrOf(g.id, d.policy) === pr ? { pr, from } : null;
}

type Measured = { readonly head: string; readonly fits: boolean };
type Open = { readonly state?: string; readonly headRefOid?: string; readonly headRefName?: string };

/** Before the ledger's turn: the refused repairs of this round, measured. The shared list answers, GitHub is not asked. What could not be read is asked again. */
export function measureRefused(d: ConductorDeps, l: Ledger, list: ReadonlyMap<number, Open>): ReadonlyMap<number, Measured> {
  const waiting = Object.values(l.goals).flatMap(g => {
    const refused = refusedRepair(d, l, g), item = refused && list.get(refused.pr);
    return refused && item?.state === 'OPEN' && item.headRefOid && item.headRefName && item.headRefOid !== refused.from && g.sizeReadAt !== item.headRefOid
      ? [{ pr: refused.pr, branch: item.headRefName, head: item.headRefOid }] : [];
  });
  const from = Math.floor(d.now.getTime() / 60_000) % Math.max(1, waiting.length);   // an unreadable one must not keep the others waiting
  return new Map([...waiting.slice(from), ...waiting.slice(0, from)].slice(0, PER_ROUND).flatMap(t => {
    const files = filesAgainstMain(d.ports.repairFacts, t);
    return files === null ? [] : [[t.pr, { head: t.head, fits: files <= d.policy.foreignPr.fileCap }] as const];
  }));
}

/** In the turn: such a repair is finished work. Its head goes to the check, which alone says whether it is good, and the false failure is taken off. */
export function reclaimRefused(d: ConductorDeps, l: Ledger, sizes: ReadonlyMap<number, Measured>): void {
  for (const g of sizes.size ? Object.values(l.goals) : []) {
    const refused = refusedRepair(d, l, g), size = refused && sizes.get(refused.pr);
    if (!refused || !size) continue;
    const { pr } = refused, { head } = size, gate = l.pregates[String(pr)];
    g.sizeReadAt = head;
    if (!size.fits) continue;
    if (gate?.head === head && gate.state === 'red') continue;   // judged since: the repair of that red goes on
    if (gate && gate.head !== head && ['queued', 'running'].includes(gate.state)) { delete g.sizeReadAt; continue; }   // an older head is at its check: next round
    if (gate?.head !== head) l.pregates[String(pr)] = { pr, head, cell: null, world: null, version: g.version, state: 'queued', tried: [], requeues: 0, at: d.now.toISOString() };
    (l.batches[g.batch!]!.produced ??= {})[g.id] = `head:${pr}:${head}`;
    g.failureHistory = g.failureHistory?.filter(row => !REFUSED.test(row));
    if (l.recentOutcomes) l.recentOutcomes = l.recentOutcomes.filter(o => o.id !== g.id || o.shape !== 'oversized-pr' && o.shape !== 'unmeasured-pr');
    g.attempts = Math.min(g.attempts, Math.max(0, d.policy.placement.retryMax - 1));   // a red check may still ask for one repair
    delete g.cls; delete g.wait;
    g.status = 'autopsy'; g.repairCheck = { pr, head }; g.progressAt = d.now.toISOString(); g.why = `awaiting check of #${pr} at ${head}`;
    event(d, { kind: 'refused-size-reclaimed', cell: g.id, pr, head });
  }
}
