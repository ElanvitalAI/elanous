import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failures, promoteRepeatFailures } from '../../../kit/failure-inbox/index.js';
import { emptyPromiseWhy } from '../../../kit/goal-contract/empty-promise.js';
import { recoverFleet } from '../../../kit/review-loop/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const LINE = 'REVIEW fleet unavailable for review', START = Date.parse('2026-12-31T10:00:00Z');
/** What the record of 12-31 said, with made-up servers. */
const WAITED = 'server-a · terra=wait · gemini-acp=wait · agy-claude=wait · wait-expired · terra: hq: review cap 0 · server-a: review cap 0 | gemini-acp: hq: review cap 0';
const UNREACHABLE = 'server-b · terra=remote · body-infra · ssh unavailable';
const BOTH = 'server-a · terra=remote · body-infra · gemini-acp=wait · wait-expired · ssh unavailable · gemini-acp: hq: review cap 0';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-WAIT-FOR-A-REVIEWER-IS-NO-FAULT', title: 'Reviews that found every place taken make no cell; a server that cannot be reached still does',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'review-waits-'));
    try {
      const after = async (name: string, evidence: string): Promise<{ count: number; cells: number }> => {
        const state = join(root, name);
        for (let i = 0; i < 6; i++) await recoverFleet(state, START + i * 600_000, 'review', `PR ${9000 + i} placement unavailable: ${evidence}`);
        const cells: string[] = [];
        promoteRepeatFailures(state, START + 7_200_000, (_version, cell) => { cells.push(cell.id); return cell.id; });
        const seen = { count: failures(state).find(f => f.line === LINE)?.count ?? 0, cells: cells.length };
        ctx.recorder.event('reviews.refused', { name, ...seen });
        return seen;
      };
      const waited = await after('waited', WAITED), broken = await after('unreachable', UNREACHABLE), both = await after('both', BOTH);
      if (waited.count !== 1 || waited.cells !== 0) return simWorldFailure(`six reviews that only waited: expected one record and no cell, observed ${JSON.stringify(waited)}`);
      if (broken.count !== 6 || broken.cells !== 1) return simWorldFailure(`six reviews that could not reach their server: expected count 6 and one cell, observed ${JSON.stringify(broken)}`);
      if (both.count !== 6 || both.cells !== 1) return simWorldFailure(`one server unreachable and the others full: expected count 6 and one cell, observed ${JSON.stringify(both)}`);
      // The other maker of the same evening: the rest of a split that asks for «remaining cases» and says none of them.
      const proof = { kind: 'sim', ref: 'judge/X', status: 'exists' };
      const why = (claim: string) => emptyPromiseWhy({ id: 'POST-LAND-CORE-9000-REST-OPEN', contract: { contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' },
        core: [{ id: 'C1', claim, security4: 'none', proof }], edges: [{ id: 'E1', case: 'a title of one word', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: 'a card is opened', proof }] } });
      const empty = why('Establish coverage for remaining unaffected input cases beyond the examples exercised.'), named = why('Establish coverage for a title that is longer than one line.');
      ctx.recorder.event('rest.promise', { empty, named });
      if (!empty?.startsWith('Its promise names no fault')) return simWorldFailure(`a rest that names no case: expected a refusal, observed ${empty}`);
      if (named !== null) return simWorldFailure(`a rest that names its case: expected none, observed ${named}`);
      return { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
