// HEAL-FIX-GATE-CAPACITY-LOW-2612231107-REST-U1 — Unreadable gate capacity neither fires Gate capacity low nor closes an open episode
import { utimesSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick, READS, readLiveGateHosts } from '../../../kit/director-catch/live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type HealState = { episodes: Record<string, { status: string }> };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HEAL-FIX-GATE-CAPACITY-LOW-2612231107-REST-U1',
    title: 'Unreadable gate capacity neither fires Gate capacity low nor closes an open episode',
    async run(ctx) {
      const root = ctx.universeRoot;
      const now = Date.UTC(2026, 11, 25, 10, 0, 0);
      const minute = 60_000;
      const head = 'a'.repeat(40);
      const prevLedger = process.env.RESOURCE_FACTS_LEDGER;

      const stampOrgan = (path: string, at: number) => {
        writeJsonAtomic(join(root, path), { at: new Date(at).toISOString() });
        utimesSync(join(root, path), new Date(at), new Date(at));
      };

      const tick = (offsetMin: number, hosts: (lane: string) => readonly string[] | null) => {
        const at = now + offsetMin * minute;
        stampOrgan('loop-agents/heal/last-tick.json', at);
        stampOrgan('land-rail/main-status.json', at);
        return catchTick(root, at, {
          decisions: [],
          snapshot: { at, count: 0 },
          git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : '100' }),
          hosts,
          door: () => ({ rc: 0, out: 'ok' }),
        }).result;
      };

      const statusOf = (key: string) =>
        readJson<HealState>(join(root, 'loop-agents/fed-auditor/catch/heal.json'))?.episodes[key]?.status;

      try {
        // 1. Live reader with missing world ledger returns null -> missing includes 'gate-capacity', no false Gate capacity low hit.
        process.env.RESOURCE_FACTS_LEDGER = join(root, 'missing-world-ledger.jsonl');
        resetResourceFactsCache();
        const unreadableLive = tick(0, readLiveGateHosts(now));
        ctx.recorder.event('unreadable.live', { active: unreadableLive.active, missing: unreadableLive.missing });
        if (!unreadableLive.missing.includes('gate-capacity'))
          return simWorldFailure(`Expected 'gate-capacity' in missing for unreadable ledger; got ${JSON.stringify(unreadableLive.missing)}`);
        if (unreadableLive.active.some(k => k.startsWith('Gate capacity low:')))
          return simWorldFailure(`Unreadable ledger must not fire Gate capacity low; got ${JSON.stringify(unreadableLive.active)}`);

        // 2. Readable low capacity (1 < 2) opens Gate capacity low.
        const low = tick(1, () => ['only-one']);
        const lowStatus = statusOf('Gate capacity low:pregate');
        ctx.recorder.event('readable.low', { active: low.active, status: lowStatus });
        if (!low.active.includes('Gate capacity low:pregate') || lowStatus !== 'open')
          return simWorldFailure(`Expected open Gate capacity low:pregate; got active=${JSON.stringify(low.active)} status=${lowStatus}`);

        // 3. Subsequent unreadable reading past wait_min deadline must NOT close the open Gate capacity low episode.
        const unreadableOpen = tick(7, () => null);
        const statusWhileUnreadable = statusOf('Gate capacity low:pregate');
        ctx.recorder.event('unreadable.while_open', {
          reads: READS['Gate capacity low'],
          missing: unreadableOpen.missing,
          status: statusWhileUnreadable,
        });
        if (!unreadableOpen.missing.includes('gate-capacity'))
          return simWorldFailure(`Expected 'gate-capacity' in missing; got ${JSON.stringify(unreadableOpen.missing)}`);
        if (statusWhileUnreadable !== 'open')
          return simWorldFailure(`Unreadable capacity must keep episode open; got status=${statusWhileUnreadable}`);

        // 4. Subsequent healthy capacity (2 >= 2) past the updated deadline closes the episode.
        const recovered = tick(13, () => ['host-a', 'host-b']);
        const statusAfterRecovery = statusOf('Gate capacity low:pregate');
        ctx.recorder.event('readable.recovered', { missing: recovered.missing, status: statusAfterRecovery });
        if (recovered.missing.includes('gate-capacity') || statusAfterRecovery !== 'closed')
          return simWorldFailure(`Expected closed after recovery; got missing=${JSON.stringify(recovered.missing)} status=${statusAfterRecovery}`);

        return { ok: true };
      } finally {
        if (prevLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
        else process.env.RESOURCE_FACTS_LEDGER = prevLedger;
        resetResourceFactsCache();
      }
    },
  },
];
