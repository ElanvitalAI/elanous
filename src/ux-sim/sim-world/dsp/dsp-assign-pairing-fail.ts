// DSP-ASSIGN-PAIRING-FAIL-2 — a hand is paired at most once per DSP tick.
// A second pick (brain/voice) is deferred, not failed. The minih ledger limitation stays pinned:
// HQ ledger unreachable (`eln msg list` fails) → hint mail never read (readback-failed).
import {
  MINIH_LEDGER_LIMITATION,
  minihLedgerLimitation,
  pairOncePerTick,
  type PairingCandidate,
} from '../loop-agent/dsp-assign-pairing-fail-pairing.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DSP-ASSIGN-PAIRING-FAIL-2',
    title: 'A second pick is deferred while the minih ledger limitation remains pinned',
    async run(ctx) {
      const candidates: PairingCandidate[] = [
        { hand: { seat: 'HAND-A' }, cellId: 'RDY-1', pick: 'assign' },
        { hand: { seat: 'HAND-A' }, cellId: 'RDY-1', pick: 'brain' },
        { hand: { seat: 'hand-a' }, cellId: 'RDY-1', pick: 'voice' },
        { hand: { seat: 'HAND-B' }, cellId: 'RDY-2', pick: 'assign' },
      ];
      ctx.recorder.step('pair-once');
      const out = pairOncePerTick(candidates);
      const paired = out.filter(row => row.kind === 'paired').map(row => row.seat);
      const deferred = out.filter(row => row.kind === 'deferred');
      ctx.recorder.event('pairing.tick', { paired, deferred: deferred.length });
      if (paired.join(',') !== 'HAND-A,HAND-B' || deferred.length !== 2) {
        return { ok: false, diff: `paired=${paired.join(',')} deferred=${deferred.length}` };
      }
      if (deferred.some(row => row.kind !== 'deferred' || row.why !== 'already-paired-this-tick')) {
        return { ok: false, diff: 'second pick was not deferred' };
      }
      ctx.recorder.step('minih-pin');
      const pinned = minihLedgerLimitation({ host: 'minih', msgList: null });
      const otherHost = minihLedgerLimitation({ host: 'mshq', msgList: null });
      const reachable = minihLedgerLimitation({ host: 'minih', msgList: ['hint'] });
      ctx.recorder.event('pairing.minih', {
        pinned: pinned?.why ?? null,
        otherHost: otherHost === null,
        reachable: reachable === null,
      });
      if (!pinned || pinned.why !== MINIH_LEDGER_LIMITATION || otherHost !== null || reachable !== null) {
        return { ok: false, diff: 'minih ledger limitation was not pinned' };
      }
      return { ok: true };
    },
  },
];
