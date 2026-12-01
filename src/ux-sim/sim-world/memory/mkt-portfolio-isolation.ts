// SIM-WORLD memory · MKT-MEMBER-PORTFOLIO-MEMORY (0.4.13 P2):
// Scene MKT-PORTFOLIO-ISOLATION — verifies across seeds 1-5 on legacy & graph engines:
//   1. Member A's stock/position cards produce 0 recall and 0 citation for Member B
//   2. Deleting or purging Member A's cards never mutates Member B's portfolio memory
import { join } from 'node:path';
import { createMemberPortfolioMemoryStore } from '../../../domains/member-portfolio-memory.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runMktPortfolioIsolation(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const store = createMemberPortfolioMemoryStore(join(ctx.universeRoot, `portfolio-s${ctx.seed}`));
  const tickerA = `ALPHA${ctx.seed}`;
  const tickerB = `BETA${ctx.seed}`;

  store.upsertPositionCard('member-a', {
    cardId: `pos-${ctx.seed}`,
    ticker: tickerA,
    side: 'long',
    quantity: 10 * ctx.seed,
    thesis: `private thesis for ${tickerA} seed ${ctx.seed}`,
    tags: ['private-a'],
  });
  store.upsertPositionCard('member-b', {
    cardId: `pos-${ctx.seed}`,
    ticker: tickerB,
    side: 'watch',
    quantity: 5 * ctx.seed,
    thesis: `private thesis for ${tickerB} seed ${ctx.seed}`,
    tags: ['private-b'],
  });

  // Member B must see 0 recalls and 0 citations from Member A.
  const bLeakRecall = store.recallPortfolioCards('member-b', tickerA);
  const bLeakCite = store.citePortfolioCards('member-b', 'private-a');
  if (bLeakRecall.length !== 0 || bLeakCite.length !== 0) {
    return fail('cross-member-leak-detected', { bLeakRecall, bLeakCite });
  }

  // Member A must still recall and cite its own card cleanly.
  const aOwn = store.citePortfolioCards('member-a', tickerA);
  if (aOwn.length !== 1 || aOwn[0]?.ownerMemberId !== 'member-a') {
    return fail('member-a-self-recall-failed', aOwn);
  }

  // Delete + purge on Member A must leave Member B's matching cardId intact.
  const deletedA = store.deleteMemberPortfolioCard('member-a', `pos-${ctx.seed}`);
  const bAfterDel = store.recallPortfolioCards('member-b', tickerB);
  if (!deletedA || bAfterDel.length !== 1 || bAfterDel[0]?.ticker !== tickerB) {
    return fail('delete-crossed-member-boundary', { deletedA, bAfterDel });
  }

  store.upsertPositionCard('member-a', {
    cardId: `extra-${ctx.seed}`,
    ticker: `EXTRA${ctx.seed}`,
    side: 'long',
    quantity: 1,
    thesis: 'extra position before purge',
  });
  const purged = store.purgeMemberPortfolio('member-a');
  const bAfterPurge = store.recallPortfolioCards('member-b');
  if (purged !== 1 || store.recallPortfolioCards('member-a').length !== 0 || bAfterPurge.length !== 1) {
    return fail('purge-crossed-member-boundary', { purged, bAfterPurge });
  }

  ctx.recorder.event('memory:mkt-portfolio-isolation', {
    seed: ctx.seed,
    engine: ctx.engine,
    bLeakCount: bLeakRecall.length + bLeakCite.length,
    bSurvivingCount: bAfterPurge.length,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MKT-PORTFOLIO-ISOLATION',
    title: 'MKT-MEMBER-PORTFOLIO-MEMORY enforces 0 cross-member recall/citation and member-scoped delete/purge',
    run: runMktPortfolioIsolation,
  },
];
