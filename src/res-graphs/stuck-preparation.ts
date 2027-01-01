// SPOT-DIFFERENT-STILL-WORKS, the outer round. S: a kind of machine that fails twice for one reason is left alone for hours. C: nobody was asked why, so
// the next machine of that kind met the same fault (12-23: four images, one missing mark, five machines). Q: who repairs the cause, and who tries again?
// A: the second machine that stops at the same step for the same reason makes one repair goal. When the repair is installed the kind is tried again by
// itself (`prepId` in failureHolds), and a machine that passes the step closes the question.
// Observe = prepare-stops.json · judge = the newest two of one kind · recover = one record and one goal in the failure inbox.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReadyExit, ReadyResult, StopCode } from '../kit/spot-ready/index.js';
import { writeJsonAtomic } from '../kit/homeostasis/ledger.js';

/** One prepared machine: its kind (cloud and image), what it was prepared with, and where it stopped for good. */
export interface Preparation { readonly host: string; readonly kind: string; readonly prep: string; readonly at: string; readonly exit: ReadyExit; readonly stops: readonly { step: string; code: StopCode; why: string }[] }
/** Not the machine, and nothing to repair in its preparation: the cloud took it, a rule keeps that work away, or HQ itself was busy. */
const NOT_A_FAULT: readonly StopCode[] = ['reclaimed', 'not-allowed', 'ledger-held', 'ledger-busy', 'not-measured'];
const KEPT = 60;   // not-policy: rows of the file, about two days of machines

const file = (dir: string) => join(dir, 'prepare-stops.json');
export function preparations(dir: string): Preparation[] {
  if (!existsSync(file(dir))) return [];
  try { return JSON.parse(readFileSync(file(dir), 'utf8')) as Preparation[]; } catch { return []; }   // a file cut in the middle starts over
}
export function notePreparation(dir: string, p: Omit<Preparation, 'stops'> & Pick<ReadyResult, 'gaveUp'>): void {
  if (p.exit === 'later') return;   // it is asked again: no end yet
  const { gaveUp, ...row } = p;
  writeJsonAtomic(file(dir), [...preparations(dir).filter(r => r.host !== p.host), { ...row, stops: gaveUp.map(s => ({ step: s.step, code: s.code, why: s.why })) }].slice(-KEPT));
}

export interface Stuck { readonly kind: string; readonly step: string; readonly code: StopCode; readonly hosts: readonly string[]; readonly whys: readonly string[] }
/** Pure: the kinds whose newest two machines, prepared with the same code, stopped at the same step for the same reason. */
export function stuckKinds(rows: readonly Preparation[]): Stuck[] {
  const kinds = new Map<string, Preparation[]>();
  for (const r of rows) kinds.set(r.kind, [r, ...kinds.get(r.kind) ?? []]);
  return [...kinds].flatMap(([kind, [last, before]]) => {
    if (!last || !before || last.prep !== before.prep) return [];
    const same = last.stops.find(s => !NOT_A_FAULT.includes(s.code) && before.stops.some(b => b.step === s.step && b.code === s.code));
    return same ? [{ kind, step: same.step, code: same.code, hosts: [before.host, last.host], whys: [before.stops.find(b => b.step === same.step)!.why, same.why] }] : [];
  });
}

const refOf = (s: Pick<Stuck, 'kind' | 'step' | 'code'>) => `spot-prepare:${s.kind}:${s.step}:${s.code}`;
/** Same fault, same goal, however often it is met. Times, hosts and the words of the machine are evidence. */
export async function askForRepairs(dir: string, root: string, now: number): Promise<{ asked: string[]; answered: string[] }> {
  // The failure inbox is needed only when the preparation round asks for repairs.
  const { closeFailure, failures, submitFailure } = await import('../kit/failure-inbox/index.js');
  const rows = preparations(dir), stuck = stuckKinds(rows), open = failures(root).filter(f => f.closed === undefined && f.ref?.startsWith('spot-prepare:'));
  const asked: string[] = [], answered: string[] = [];
  for (const s of stuck) {
    const ref = refOf(s);
    if (open.some(f => f.ref === ref)) continue;
    await submitFailure(`New machines of one kind stop at the step «${s.step}» (${s.code})`, { kind: 'loop', ref, by: 'GUARDIAN', priority: 'P0',
      goalId: `SPOT-STUCK-${s.step}-${s.code}-${createHash('sha256').update(s.kind).digest('hex').slice(0, 6)}`.toUpperCase(),
      evidence: `Kind: ${s.kind}\n${s.hosts.map((h, i) => `${h}: ${s.whys[i]}`).join('\n')}`,
      done: `A new machine of this kind passes the step «${s.step}» of graphs/units/spot-ready.yaml. First find out why both machines stopped there; the answer is in the pull request. `
        + 'Repair the preparation, its repair of that step or the image bake, whichever holds the cause. A scene replays what the machines said: green with the repair, red without it. '
        + 'Never copy or write a login file, make a key, open a port or skip the step.' }, root, now);
    asked.push(ref);
  }
  // A later machine of that kind that went past the step is the proof. It ends the question however the repair got there.
  for (const f of open) {
    const good = rows.filter(r => f.ref!.startsWith(`spot-prepare:${r.kind}:`)).at(-1);
    if (!good || good.exit === 'lost' || Date.parse(good.at) <= f.submitted || good.stops.some(s => refOf({ kind: good.kind, step: s.step, code: s.code }) === f.ref)) continue;
    await closeFailure(f.id, `test green ${good.host} passed the step`, root, now);
    answered.push(f.ref!);
  }
  return { asked, answered };
}
