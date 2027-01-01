// GREEN-ON-MANY-MAINS (12-24): main takes 15 PRs while one landing check runs, so a PR was measured again without end (#51905 GREEN on 22 mains in a
// row, nothing landed for 4 h). S: the desk keeps every check of a head. Q: when does the last GREEN stand although main moved again? A: after
// `steady_greens` different mains in a row. For gate code DIRECTOR asks four things more (12-24), and each one unread is a «no».
// Observation: the carry row names the count, or what was missing. Decision: here. Recovery: «no» = the check runs again, as before.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

type Git = (args: string[]) => { status: number | null; stdout: string };

/** On how many different mains the newest checks of this very head were GREEN, back to its last RED. A check without a result measured nothing and
 *  does not count. 0 when `from` is not the newest of them: only the last answer can speak for the ones before it. `whole` = only checks that ran
 *  every test they reached: a narrowed one, one whose far tests were cut and one that ended late do not count, and do not break the row either. */
export function greenMainsInARow(root: string, pr: number, head: string, from: string, whole = false): number {
  const { liveDeskStore } = require('../gate-desk/live.js') as typeof import('../gate-desk/live.js');
  const { validCheapReceipt } = require('../gate-desk/cheap-check.js') as typeof import('../gate-desk/cheap-check.js');
  const ended = liveDeskStore(root).list('cheap-check-').filter(j => j.kind === 'cheap-check' && j.status === 'done' && j.params.pr === String(pr)
    && j.params.head === head && validCheapReceipt(j)).sort((a, b) => (b.endedAt ?? b.updatedAt).localeCompare(a.endedAt ?? a.updatedAt));
  if (ended[0]?.params.main !== from) return 0;
  const red = ended.findIndex(j => j.result?.rc !== 0), row = red < 0 ? ended : ended.slice(0, red);
  const all = (receipt: string): boolean => {
    try { const s = JSON.parse(readFileSync(receipt, 'utf8')).selection; return s?.cut === false && Number.isInteger(s.tests) && s.tests === s.of && !s.late?.length; } catch { return false; }
  };
  return new Set(row.filter(j => !whole || (!j.params.only && all(j.result!.receiptPath!))).map(j => j.params.main)).size;
}

/** What measures a gate PR: a policy value, a ratchet, a work rule or an expected answer that is there already. A new file only adds. */
const RULE = /^(?:graphs\/policies|scripts\/ratchets|\.rules|src\/ux-sim\/worlds\/(?:expect|packs))\//;

/** Why a gate PR has to be measured once more although it is GREEN on enough mains · null = its last GREEN stands. */
export function gateStandsWhy(a: { git: Git; root: string; pr: number; head: string; base: string; main: string; own: readonly string[]; decisions?: string | undefined }): string | null {
  try {
    const review = join(a.root, 'review-results', `pr-${a.pr}-${a.head.slice(0, 12)}.json`);
    if (!existsSync(review)) return 'gate code: no review of this head';
    const r = JSON.parse(readFileSync(review, 'utf8'));
    if (r.reviewed !== true || r.headCommit !== a.head || r.invalid === true || r.stale === true || !['pass', 'warn'].includes(r.verdict)
      || (r.basedOn && r.deltaAssessment !== 'full-diff')) return 'gate code: no full review of this head';
    if (![r.mustFix, r.securityFindings, r.findings].every(Array.isArray) || r.mustFix.length || r.securityFindings.length
      || r.findings.some((f: { class?: unknown }) => f?.class !== 'edge')) return 'gate code: the review of this head left a core finding';
    const { directorEdge } = require('../requirement-judge/edge-ruling.js') as typeof import('../requirement-judge/edge-ruling.js');
    if (!directorEdge(a.pr, a.head, a.decisions)) return "gate code: DIRECTOR's EDGE does not stand on this head";
    const show = (rev: string, path: string): string | null => { const x = a.git(['show', `${rev}:${path}`]); return x.status === 0 ? x.stdout : null; };
    const rule = a.own.find(f => RULE.test(f) && show(a.base, f) !== null);
    if (rule) return `gate code: it changes a rule that measures it: ${rule}`;
    const { lostTest } = require('../fleet-conductor/light-repair.js') as typeof import('../fleet-conductor/light-repair.js');
    const names = (rev: string, dir: string): string[] => { const x = a.git(['ls-tree', '--name-only', '-z', rev, ...(dir ? ['--', `${dir}/`] : [])]); if (x.status !== 0) throw new Error('the folder could not be listed'); return x.stdout.split('\0').filter(Boolean); };
    const lost = lostTest(show, { from: a.base, head: a.head, main: a.main, base: a.base }, a.own, names);
    return lost ? `gate code: it takes back ${lost}` : null;
  } catch { return 'gate code: its review, ruling or tests could not be read'; }
}
