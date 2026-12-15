import type { SimWorldScenario } from '../types.js';

// CUSTOMER-A-REHEARSAL-1208 D5 — the chat's Elan stage must show the run this chat just started. Rehearsal 1 on minih (12:15):
// an earlier run of the same project kept «live» after its runner died (nexus restart · owner never answered). The stage had
// picked it when the chat opened, kept tailing its events forever (it never dissolves), so the new run (g2 · 8 parts) was never
// shown; and when the new run dissolved the stage fell back to the older live one again («missing parts» · 12:11 artifacts).
const P = 'project-customer-a';
const zombie = { organ: 'run-old', title: 'Weekly R&D rollup', project: P, gen: 1, lastSeq: 44, lastAt: '2026-12-08T03:11:56.527Z', dissolved: false };
const fresh = { organ: 'run-new', title: 'Weekly R&D rollup', project: P, gen: 2, lastSeq: 12, lastAt: '2026-12-08T03:16:09.000Z', dissolved: false };
const freshDone = { ...fresh, lastSeq: 86, lastAt: '2026-12-08T03:20:19.475Z', dissolved: true };
const other = { organ: 'run-other', title: 'x', project: 'another', gen: 1, lastSeq: 3, lastAt: '2026-12-08T03:30:00.000Z', dissolved: false };

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'DESKTOP-STAGE-FOLLOWS-NEWEST-RUN', title: 'The chat stage moves to the newest run of its project and never falls back to an older run still marked live',
    async run(ctx) {
      const mod = await import(new URL('../../../../apps/pwa/src/lib/elan-stage-client.ts', import.meta.url).href) as Record<string, unknown>;
      const follow = mod.stageOrganToFollow as undefined | ((organs: unknown[], project: string, shown: { organ: string; lastAt: string | null } | null) => { organ: string } | null);
      if (typeof follow !== 'function') {
        const picked = (mod.organForChat as (o: unknown[], p: string) => { organ: string } | null)([zombie, freshDone, other], P);
        ctx.recorder.event('desktop.stage-follow.check', { ok: false, rule: 'missing', afterDonePicks: picked?.organ ?? null });
        return { ok: false, diff: `no follow rule · after the new run dissolved the stage picks ${picked?.organ ?? 'nothing'} (an older run still marked live)` };
      }
      const opening = follow([zombie], P, null)?.organ ?? null;                       // only the old one exists: show it
      const switched = follow([fresh, zombie, other], P, zombie)?.organ ?? null;      // a newer run of the project starts: move to it
      const stays = follow([fresh, zombie], P, fresh)?.organ ?? null;                // following the newest: stay
      const afterDone = follow([freshDone, zombie, other], P, freshDone)?.organ ?? null; // the new run dissolved: never back to the older one
      const ok = opening === 'run-old' && switched === 'run-new' && stays === 'run-new' && afterDone === null;
      ctx.recorder.event('desktop.stage-follow.check', { ok, opening, switched, stays, afterDone });
      return ok ? { ok: true } : { ok: false, diff: `opening=${opening} switched=${switched} stays=${stays} afterDone=${afterDone}` };
    } },
];
