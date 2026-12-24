// FLEET-PRS-LAND-BY-THEMSELVES: a source PR of the fleet lands without a hand, a person's never, a protected path never, and after the counted number it stops.
// Real: everything of CANARY-DOORS (queue, train, git, merge lock, share, kinds, holds, review reader) and the conductor's ledger file. Replaced: the same.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { systemTakes } from '../../../land-graph/train/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { serve, world } from './canary-doors.js';

const n = (i: number) => 50620 + i; // outside the 10 % share: only the fleet's own rule can land them
const MORE = Object.fromEntries([...Array(8).keys()].map(i => [n(i), `src/sim/part-${i}.ts`]));
const SEAT = 50630, SEATS_BRANCH = 50631, NEW_HEAD = 50632, VAULT = 50640, MONEY = 50641, INSTALLER = 50642, INPUT = 50643, FEWER = 50507;
const PATHS = { [SEAT]: 'src/sim/seat.ts', [SEATS_BRANCH]: 'src/sim/seat-two.ts', [NEW_HEAD]: 'src/sim/moved.ts', [VAULT]: 'src/vault/open.ts', [MONEY]: 'src/billing/charge.ts', [INSTALLER]: 'src/installer/run.ts', [INPUT]: 'src/skydive/click.ts' };
// inside the 10 % share, no goal of the fleet: the ordinary door once `source` is named
const NAMED = { 50800: 'src/sim/plain.ts', 50801: 'src/vault/open.ts', 50802: 'src/billing/charge.ts', 50803: 'src/installer/run.ts', 50804: 'src/skydive/click.ts', 50805: 'src/kit/cleanup/run.ts', 50806: 'src/billing/charge.test.ts' };
type World = Awaited<ReturnType<typeof world>>;
function book(w: World, prs: readonly number[]) {
  const dir = join(w.paths.stateRoot, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
    goals: Object.fromEntries(prs.map(pr => [`G${pr}`, { pr: String(pr), ship: { branch: pr === SEATS_BRANCH ? 'OP/by-hand' : `capsule/g-${pr}` } }])),
    pregates: Object.fromEntries(prs.map(pr => [pr, { pr, head: pr === NEW_HEAD ? 'f'.repeat(40) : w.heads.get(pr), state: 'handled' }])),
  }));
}
const list = (merged: string) => merged.split(',').filter(Boolean).map(Number);

const CASES: Record<string, (root: string) => Promise<unknown>> = {
  // eight green source PRs of the fleet: five land, then it stops, says which, and a new count lets the rest land
  'STOPS-AFTER-FIVE': async root => {
    const w = await world(root, '0', MORE), prs = Object.keys(MORE).map(Number); book(w, prs);
    const r = await serve(w, prs), stopped = r.events.filter(e => e.event === 'train.fleet-stopped'), five = list(r.merged);
    const said = systemTakes(w.paths, prs.find(p => !five.includes(p))!, w.heads.get(prs.find(p => !five.includes(p))!)!);
    await w.set('system_lands.fleet.left', '9'); const next = await serve(w, [], { again: true });
    return (five.length === 5 && stopped.length === 1 && String((stopped[0]!.prs as number[]).slice().sort()) === String(five) && r.count('train.fleet-landed') === 5 && r.count('train.none-left') === 3 && /no landings are left/.test(said) && list(next.merged).length === 8) || { r, next, said }; },
  // no goal in the ledger, a goal on a seat's branch, a head the fleet's gate never saw: the hand line's
  'NOT-A-PERSONS-PR': async root => { const w = await world(root, '0', { ...MORE, ...PATHS }); book(w, [n(0), SEATS_BRANCH, NEW_HEAD]); const r = await serve(w, [n(0), SEAT, SEATS_BRANCH, NEW_HEAD]); return r.merged === `${n(0)}` || r; },
  'NOT-A-PROTECTED-PATH': async root => { const w = await world(root, '0', { ...MORE, ...PATHS }), all = [n(0), VAULT, MONEY, INSTALLER, INPUT, FEWER]; book(w, all); const r = await serve(w, all); return r.merged === `${n(0)}` || r; },
  // `source` is named for everyone: plain code and a test land, a protected path waits for a person although its review is clear
  'NAMED-SOURCE-KEEPS-PERSON-PATHS': async root => { const w = await world(root, '100', NAMED); await w.set('system_lands.named', 'docs,tests,source,policy'); const all = Object.keys(NAMED).map(Number), r = await serve(w, all);
    return (list(r.merged).sort().join() === '50800,50806' && all.slice(1, 6).every(pr => r.has('train.needs-person', pr))) || r; },
  // the other gates hold as before: a person's hold, a core finding, a conflict with main, the share at 0
  'OTHER-GATES-HOLD': async root => {
    const w = await world(root, '0', MORE); book(w, Object.keys(MORE).map(Number)); w.review(n(0), 'fail');
    const r = await serve(w, [n(0), n(1), n(2)], { conflict: n(1) }); await w.set('system_share_pct', '0'); const off = await serve(w, [n(3)], { line: '-2' });
    return (r.merged === `${n(2)}` && off.merged === `${n(2)}`) || { r, off }; },
};
export const simWorldScenarios: readonly SimWorldScenario[] = Object.entries(CASES).map(([name, run]) => ({
  id: `FLEET-PRS-LAND-${name}`, title: `The fleet's own source PRs land without a hand: ${name}`,
  async run(ctx) { const r = await run(ctx.universeRoot); return r === true ? { ok: true } : simWorldFailure(`FLEET-PRS-LAND-${name}`, JSON.stringify(r, (k, v) => k === 'events' ? (v as Record<string, unknown>[]).map(e => [e.event, e.pr, String(e.why ?? e.error ?? e.detail ?? '').slice(0, 90)].filter(Boolean).join(' ')).slice(-40) : v)); },
}));
