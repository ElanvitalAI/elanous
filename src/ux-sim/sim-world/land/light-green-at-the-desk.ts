// LIGHT-GREEN-AT-THE-DESK. S: the light check of a head is GREEN and has its receipt on the train. C: the hand line's question ordered the whole landing check of
// that head all the same, and the car waited ten minutes for it. Q: may the question use the light GREEN? A: yes, on the terms the pick has: main touched nothing
// of it, no later RED, young enough, and tests beside the change that it left out are measured first. In every other case the whole check, as before.
// Real: the question of the hand line, the receipt folder, receipt-carry, the desk's store, the value ledger, git. Given: the receipt's text, what the hand line holds.
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { desk } from './system-measures-its-share.js';

const DOC = 50504, TEST = 50505, ALWAYS = 50508, OTHER = 50509, MIN = 60_000;
type Desk = Awaited<ReturnType<typeof desk>>;

/** A PR of the system's share whose light check was GREEN on the main of then; main has moved on since, elsewhere. */
async function lit(root: string, pr: number, o: { ran?: string[]; ageMin?: number; ticket?: boolean; then?: (w: Desk) => unknown } = {}) {
  const w = await desk(root, o.ticket !== false, { [ALWAYS]: 'graphs/policies/always-ratchets.yaml', [OTHER]: 'docs/notes/other.md' });
  w.clash(ALWAYS, false, 'schema: 1\ntests:\n  - scripts/ratchets/*.test.ts\n');
  const main = w.main(), head = w.heads.get(pr)!, when = new Date(Date.now() - (o.ageMin ?? 5) * MIN);
  const write = (kind: 'GREEN' | 'RED', at: Date) => { const dir = join(w.paths.seatState, 'RES/evidence', `PREGATE-${kind}`, `${pr}-${head.slice(0, 12)}-sim`), file = join(dir, 'receipt.json'); mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify({ schema: 1, tool: 'A161', pr, head, base: main, originMain: main, mainMerged: true, host: 'sim', status: 'LIGHT_PASS_NOT_FULL_GATE', failure: null, focused: o.ran ?? [],
      steps: ['merge-main', 'rules-and-ratchets', 'focused', 'changed-tsc'].map(name => ({ name, exit: 0 })) })); utimesSync(file, at, at); };
  write('GREEN', when); w.clash(OTHER); await o.then?.(w);
  return { w, red: () => write('RED', new Date()), said: () => { const why = w.ask(pr); return [why, ...w.jobs(pr).map(j => j.params.only ?? 'everything')]; } };
}

const CASES: Record<string, (root: string) => Promise<unknown>> = {
  /** It may: main moved elsewhere. No check is ordered, also when the desk is full, and the question can come again. */
  async mayUse(root) { const s = await lit(root, DOC); return [s.said(), s.said()]; },
  async deskIsFull(root) {
    const s = await lit(root, DOC, { then: w => { w.ask(TEST); const one = w.jobs(TEST)[0]!; for (let i = 1; i <= 20; i++) w.store().write({ ...one, key: `cheap-check-sim${i}`, params: { ...one.params, pr: String(60_000 + i) } }); } });
    return s.said();
  },
  /** The light check left out the PR's own test: that one is measured, not everything; a second question orders no second check. */
  async leftOneOut(root) {
    const s = await lit(root, TEST), asked = [s.said(), s.said()], row = readFileSync(s.w.paths.ledgerFile, 'utf8').split('\n').filter(l => l.includes('train.desk-asked')).map(l => (JSON.parse(l) as { light?: string }).light);
    return { asked, row };
  },
  /** It may not. */
  async mainChangedTheSameFile(root) { return (await lit(root, DOC, { then: w => { w.clash(DOC); } })).said(); },
  async redSince(root) { const s = await lit(root, DOC); s.red(); return s.said(); },
  async tooOld(root) { return (await lit(root, DOC, { ageMin: 361 })).said(); },
  async switchedOff(root) { return (await lit(root, DOC, { then: w => w.set('freshness.big_green_lands', '0') })).said(); },
  /** No receipt it can board on: a GREEN alone would leave it with neither line. */
  async noTicket(root) { return (await lit(root, DOC, { ticket: false })).said(); },
};
const ALL = ['', 'everything'], OWN = ['', 'near src/sim/two.test.ts'];
const WANT = { mayUse: [[''], ['']], deskIsFull: [''], leftOneOut: { asked: [OWN, OWN], row: [OWN[1]] }, mainChangedTheSameFile: ALL, redSince: ALL, tooOld: ALL, switchedOff: ALL, noTicket: ALL };

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'LIGHT-GREEN-AT-THE-DESK', title: 'The hand line\'s question uses a light GREEN on the pick\'s terms, and orders the whole check in every other case', async run(ctx) {
  const got: Record<string, unknown> = {};
  for (const [name, run] of Object.entries(CASES)) got[name] = await run(join(ctx.universeRoot, name));
  ctx.recorder.event('land.light-green-at-the-desk', got);
  return JSON.stringify(got) === JSON.stringify(WANT) ? { ok: true } : { ok: false, reason: 'the question does not read the light GREEN as the pick does', diff: JSON.stringify({ got, want: WANT }) };
} }];
