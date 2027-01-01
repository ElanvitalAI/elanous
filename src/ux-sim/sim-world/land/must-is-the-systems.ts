// MUST-IS-THE-SYSTEMS: what `land train must` puts first is the system's, whatever its number, and only its place changes.
// 12-24: four repairs with numbers ending in 76, 96, 97 and 98 were put first while the system had 60 of 100. The train left them out before it read the order.
// Real: everything of CANARY-DOORS (queue, train, git, merge lock, share, kinds, holds, review reader) and the ledger of operating values. Replaced: the same.
import { setHold } from '../../../land-graph/land-graph.js';
import { outsideShare, shareOf, systemTakes, trainPolicyReader } from '../../../land-graph/train/live.js';
import { formatMustLandValue } from '../../../land-graph/train/must-land.js';
import type { SimWorldScenario } from '../types.js';
import { serve, world } from './canary-doors.js';

const [A, B, HELD, FAILS, CLASH, VAULT, HANDS] = [50776, 50777, 50778, 50779, 50796, 50797, 50798]; // numbers that used to fall outside a 10% share; any share above 0 reaches them
const FILES = { [A]: 'docs/notes/a.md', [B]: 'docs/notes/b.md', [HELD]: 'docs/notes/c.md', [FAILS]: 'docs/notes/d.md', [CLASH]: 'docs/notes/e.md', [VAULT]: 'src/vault/open.ts', [HANDS]: 'docs/notes/f.md' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MUST-IS-THE-SYSTEMS', title: 'A PR on the must-land list lands by the system whatever its number; hold, review, conflict and protected paths hold as before',
  async run(ctx) {
    const release = '0.4.27', all = [A, B, HELD, FAILS, CLASH, VAULT], list = formatMustLandValue(release, all);
    const w = await world(ctx.universeRoot, '100', FILES); w.paths.release = () => release;
    const head = (pr: number) => w.heads.get(pr)!, policy = () => trainPolicyReader(w.paths.stateRoot)();
    const outside = (pr: number) => outsideShare(w.paths, pr, head(pr), policy());
    // Share above 0 reaches every number. Share 0 is the switch that still leaves the PR to the hand line.
    const stopped = { ...policy(), systemSharePct: 0 };
    const before = [outsideShare(w.paths, A, head(A), stopped), systemTakes(w.paths, A, head(A)) === '']; let asked = 0;
    await w.set('intake.release_must_land', list);
    const owned = [systemTakes(w.paths, A, head(A)), systemTakes(w.paths, HANDS, head(HANDS))];
    setHold(w.paths.stateRoot, HELD, 'wait', 'OP'); w.review(FAILS, 'fail');
    const r = await serve(w, [...all, HANDS], { conflict: CLASH, doors: { outside: (pr, h, p) => { asked++; return outsideShare(w.paths, pr, h, p); }, mustLandList: () => all } });
    // The operator's stop, another release's list and an unreadable release: by number, as before.
    const other = await world(ctx.universeRoot, '100', FILES); await other.set('intake.release_must_land', formatMustLandValue('9.9.9', [A]));
    const plain = [shareOf(w.paths, A, 0), shareOf({ ...other.paths, release: () => release }, A, 10), shareOf({ ...w.paths, release: () => null }, A, 10), shareOf(w.paths, HANDS, 10), shareOf(w.paths, A, 10)];
    await w.set('system_share_pct', '0'); const off = await serve(w, [VAULT, HANDS], { line: '-2' });
    const got = { before, owned, merged: r.merged, person: r.has('train.needs-person', VAULT), hand: r.has('built', HANDS) || r.merged.includes(String(HANDS)), left: r.left.includes(String(HANDS)), onlyTheRest: asked > 0, plain, off: off.merged };
    const want = { before: [true, true], owned: ['', ''], merged: `${A},${B},${HANDS}`, person: true, hand: true, left: false, onlyTheRest: true, plain: [0, 10, 10, 10, 100], off: `${A},${B},${HANDS}` };
    ctx.recorder.event('land.must', { merged: r.merged });
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'The must-land list did not decide whose the PR is', diff: `release ${release} expected ${JSON.stringify(want)} got ${JSON.stringify(got)}` };
  },
}];
