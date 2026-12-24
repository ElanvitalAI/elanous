import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { growth, ROOT } from '../../../../scripts/ratchets/gh-door-spawn.js';
import { baseline, countWholeReads, scan } from '../../../../scripts/ratchets/ledger-whole-read.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-C52E68C0A7F5-PROOF',
  title: 'The whole-ledger ratchet is green and detects the removed host repair',
  async run(ctx) {
    const file = 'src/guardian/host-sanity.ts';
    const source = readFileSync(join(ROOT, file), 'utf8');
    const repaired = 'readWorldView(ledger, now).actors';
    const old = 'foldWorld(readResourceLedger(ledger), now).actors';
    if (source.split(repaired).length !== 2) return { ok: false, diff: 'Expected one bounded host read to reverse' };
    const counts = scan();
    const base = baseline();
    const green = growth(counts, base);
    const reversed = growth({ ...counts, [file]: countWholeReads(source.replace(repaired, old)) }, base);
    ctx.recorder.event('ledger.ratchet', { green, reversed });
    return green.length === 0 && reversed.includes('src/guardian/host-sanity.ts 3 > 2')
      ? { ok: true } : { ok: false, diff: JSON.stringify({ green, reversed }) };
  },
}];
