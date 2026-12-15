import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { landOne, readLedger, tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { loadIncidentPolicy } from '../../../land-graph/lane-order.js';
import { loadRepairCellPolicy } from '../../../land-graph/repair-cell.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-GRAPH-CARD-EMPTY-RECIPIENT',
  title: 'Refusal ledger and incident mail agree on the writer or repair owner',
  async run(ctx) {
    const { fixture } = parse(readFileSync(new URL('../../worlds/packs/land/land-graph-card-empty-recipient.yaml', import.meta.url), 'utf8'));
    const incident = loadIncidentPolicy();
    if (!incident) return { ok: false, diff: 'missing incident policy' };
    const repair = loadRepairCellPolicy();
    const posts: string[] = [];
    const stateRoot = join(ctx.universeRoot, ctx.scenarioId);
    const deps: LandDeps = {
      stateRoot, mode: 'live', synthetic: true, slots: fixture.refusals.length, incident,
      now: () => new Date(fixture.now), listPrs: async () => [], prNow: async () => null,
      receipt: (_, head) => ({ dir: stateRoot, rawDir: stateRoot, head, host: fixture.host, focused: [ctx.scenarioId] }),
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      repairCell: { policy: () => repair, board: () => null, add() { throw new Error('unexpected board write'); } },
      land: async () => { throw new Error('unexpected land'); }, post: to => { posts.push(to); }, record() {},
    };
    // No reservation on an empty ledger, then an unknown PR against the populated ledger.
    const unreserved = async () => {
      const before = JSON.stringify(readLedger(stateRoot));
      const result = await landOne(deps, fixture.unknown, ctx.scenarioId, { why: ctx.scenarioId });
      ctx.recorder.event('land.unreserved', { reason: result.text });
      return result.rc !== 0 && /^REFUSE land-one: no open land reservation [^\n]+$/u.test(result.text)
        && before === JSON.stringify(readLedger(stateRoot)) && !posts.length;
    };
    if (!(await unreserved())) return { ok: false, diff: 'empty ledger did not refuse cleanly' };
    for (const reason of ['no response', 'permission denied']) {
      const result = await tickLand({ ...deps, listPrs: async () => { throw new Error(reason); } });
      if (result.error !== `gh-error: ${reason}` || readLedger(stateRoot).length || posts.length) {
        return { ok: false, diff: `failed discovery mutated state or lost reason: ${reason}` };
      }
      ctx.recorder.event('land.discovery.refused', { reason: result.error });
    }
    for (const f of fixture.refusals) {
      const pr: PrInfo = { number: f.pr, head: String(f.pr).padStart(40, 'a'), state: 'OPEN', draft: false,
        title: f.cls, base: 'main', body: f.body, author: incident.ownerFallback, files: [fixture.file] };
      const tick = { ...deps, listPrs: async () => [pr], prNow: async () => pr, land: async () => ({ rc: f.rc, text: f.text }) };
      await tickLand(tick);
      await tickLand(tick);
      const cards = readLedger(stateRoot).filter(r => r.event === 'card' && r.pr === f.pr);
      const expected = f.writer ?? repair.cell.owner;
      ctx.recorder.event('land.card', { pr: f.pr, to: cards[0]?.to, posts: [...posts] });
      if (cards.length !== 1 || cards[0]?.cls !== f.cls || cards[0]?.to?.length !== 1 || cards[0].to[0] !== expected
        || posts.length !== 1 || posts[0] !== expected) return { ok: false, diff: `#${f.pr}: expected ${expected}, cards=${JSON.stringify(cards)} posts=${posts}` };
      posts.length = 0;
    }
    if (!(await unreserved())) return { ok: false, diff: 'unknown PR did not refuse cleanly' };
    const cards = readLedger(stateRoot).filter(r => r.event === 'card');
    const empty = cards.filter(r => !r.to?.length).length;
    ctx.recorder.event('land.card.recipients', { empty, total: cards.length });
    return cards.length && !empty ? { ok: true } : { ok: false, diff: `empty recipients: ${empty}/${cards.length}` };
  },
}];
