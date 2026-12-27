import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveGreenDir } from '../../commitment/pregate-receipt-dir.js';
import type { BigGreen } from '../../kit/gate-desk/cheap-check.js';
import { readPregateReceipt } from '../../kit/receipt/index.js';
import { handPath } from './fleet-lands.js';

/** RECEIPT-CROSSES-CHECK-KINDS (DIRECTOR 12-25). S: the big check (pregate) of a head is GREEN. C: in twelve hours 199 such heads were measured from the
 *  start by the landing check, 155 s in the queue and 370 s to run, and 194 were GREEN again: only a landing check could answer a landing check. Q: when does
 *  the big check answer it? A: its receipt says on which main it ran which tests; the shared judgement (receipt-carry) compares that with today's main. Tests
 *  next to the change that it did not run are run first, alone: of the seven reds of that night three were in such tests.
 *  Observation: `train.big-green-used`. Decision: receipt-carry. Recovery: landed-red-live.ts writes freshness.big_green_lands 0 after its new reds. */
export const BIG_GREEN_KEY = 'land-train.yaml#freshness.big_green_lands';
/** Two programs write this receipt: pregate.py (`originMain`) and the desk (`measuredMain`, written only when its tests ran on the merged tree). */
const RATCHETS = ['rules-and-ratchets', 'ratchet'], RAN = ['focused', 'changed-tsc'];
const listed = new Map<string, { at: number; names: Map<string, string[]> }>();

export function resetBigGreenCache(): void { listed.clear(); }

function folders(dir: string, pr: number, head: string, now: number): string[] {
  let list = listed.get(dir);
  if (!list || now - list.at > 30_000 || now < list.at) { // not-policy: one listing serves the cars of one look
    const names = new Map<string, string[]>();
    try { for (const name of readdirSync(dir)) { const key = /^\d+-[0-9a-f]{12}(?=-)/.exec(name)?.[0]; if (key) names.set(key, [...names.get(key) ?? [], name]); } } catch { /* no folder = no receipt */ }
    listed.set(dir, list = { at: now, names });
  }
  return list.names.get(`${pr}-${head.slice(0, 12)}`) ?? [];
}

/** When a big check of this very head last said RED (ms · 0 = never). A GREEN from before that is not used: the head is measured again. */
export function bigRedAt(seatState: string, car: { pr: number; head: string }, now: number): number {
  const dir = join(dirname(liveGreenDir(seatState)), 'PREGATE-RED');
  return Math.max(0, ...folders(dir, car.pr, car.head, now).map(name => {
    try { return statSync(join(dir, name, 'receipt.json')).mtimeMs; } catch { return now; } // a RED that cannot be read is no reason to land
  }));
}

/** The newest big check that is GREEN for this very head, with the main it was merged into. */
export function bigGreen(seatState: string, car: { pr: number; head: string; files?: readonly string[] | null }, now: number): BigGreen | undefined {
  // Secrets, permissions, money, deletion, a customer's PC and the gate itself are measured by the landing check as before.
  if (!car.files?.length || handPath(car.files)) return undefined;
  const dir = liveGreenDir(seatState);
  return folders(dir, car.pr, car.head, now).flatMap((name): BigGreen[] => {
    const read = readPregateReceipt(join(dir, name), { expectedPr: car.pr });
    if (!read || read.head !== car.head || read.status !== 'LIGHT_PASS_NOT_FULL_GATE' || read.deltaDepth || read.mtimeMs === undefined || !RAN.every(step => read.passedSteps?.includes(step)) || !RATCHETS.some(step => read.passedSteps?.includes(step))) return [];
    let raw: { originMain?: unknown; mainMerged?: unknown; measuredMain?: unknown };
    try { raw = JSON.parse(readFileSync(join(dir, name, 'receipt.json'), 'utf8')) as typeof raw; } catch { return []; }
    const main = raw.mainMerged === true ? raw.originMain : raw.measuredMain;
    return typeof main === 'string' && /^[0-9a-f]{40}$/.test(main)
      ? [{ key: `pregate-${name}`, main, at: read.mtimeMs, host: read.host, tests: read.focused }] : [];
  }).sort((a, b) => b.at - a.at)[0];
}
