import { deepStrictEqual } from 'node:assert/strict';
import { loadTickBudgetPolicy } from '../../../kit/loop-tick-budget/index.js';
import type { ReviewWait } from '../../../kit/review-loop/index.js';
import { cardsRoot, loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { createReviewLoopBody, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-31T05:20:00Z');
const LANDED = 61000; // a landed PR's number starts here; an open one is above OPEN
const OPEN = 65000;
const headOf = (pr: number) => pr.toString(16).padStart(40, 'a');
const since = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();

/** The whole review loop with `places` free places a tick. The judge's landed asks are older than the open GREEN heads, as at headquarters. */
function loop(stateRoot: string, o: { open: number; landed: number; places: number; second?: readonly number[]; measureCostsMs?: number }) {
  const root = cardsRoot() + '/';
  const card = loadCard('review-loop', root);
  let clock = NOW;
  const started: number[] = []; const done = new Set<number>();
  const landed: ReviewWait[] = Array.from({ length: o.landed }, (_, i) => ({ pr: LANDED + i, head: headOf(LANDED + i), since: since(600 - i), scope: 'core', postLand: true }));
  const open: ReviewWait[] = Array.from({ length: o.open }, (_, i) => ({ pr: OPEN + i, head: headOf(OPEN + i), since: since(60 - i), proactive: true }));
  let round = 0;
  const deps: ReviewLoopDeps = {
    nowMs: () => clock,
    landRows: () => [],
    landQueueP0: () => new Set(),
    judgeRequests: () => landed.filter(w => !done.has(w.pr)),
    proactiveGreenWaits: () => open.filter(w => !done.has(w.pr)),
    ...(o.second ? { secondReadings: (green: readonly ReviewWait[]) => new Set(green.filter(w => o.second!.includes(w.pr)).map(w => `${w.pr}@${w.head}`)) } : {}),
    ...(o.measureCostsMs ? { identityKey: (pr: number) => { clock += o.measureCostsMs!; return `diff-${pr}`; } } : {}),
    decide: pr => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {},
      claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: 'fixture reviewer available' }),
    freeSlots: () => Math.max(0, o.places - round),
    result: pr => done.has(pr) ? { reviewer: 'terra', verdict: 'PASS', security: [], mustFix: [], shouldFix: [] } : null,
    alive: pid => started.includes(pid),
    logTail: () => '',
    start: pr => { started.push(pr); round += 1; return { ok: true, token: `slot-${pr}`, pid: pr }; },
    release: () => {}, heartbeat: () => {}, stop: () => true, writeTriage: () => true, post: () => null,
  };
  const memory = fileAgentMemory(stateRoot, card.id, card.supervisor);
  const tick = async () => {
    const from = started.length;
    round = 0;
    const { report } = await supervisorTick(card, createReviewLoopBody({ stateRoot, card }, deps), {
      memory, post: () => null, beat: () => {}, speak: () => {}, llm: null }, new Date(clock), root);
    deepStrictEqual([report.error, report.failed], [undefined, []]);
    const now = started.slice(from);
    for (const pr of now) done.add(pr);
    clock += 60_000;
    return now.map(pr => pr >= OPEN ? 'open' : 'landed');
  };
  return { tick, started };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'REVIEW-LOOP-READS-OPEN-FIRST-SHARE',
    title: 'Twenty open GREEN heads and twenty landed ones on eight places: six open and two landed start',
    async run({ universeRoot }) {
      const kinds = await loop(universeRoot, { open: 20, landed: 20, places: 8 }).tick();
      deepStrictEqual(kinds, ['open', 'open', 'open', 'landed', 'open', 'open', 'open', 'landed']);
      return { ok: true };
    },
  },
  {
    id: 'REVIEW-LOOP-READS-OPEN-FIRST-ONE-PLACE',
    title: 'With one free place a round the landed readings still get one start in four',
    async run({ universeRoot }) {
      const w = loop(universeRoot, { open: 20, landed: 20, places: 1 });
      const kinds: string[] = [];
      for (let i = 0; i < 8; i += 1) kinds.push(...await w.tick());
      deepStrictEqual(kinds, ['open', 'open', 'open', 'landed', 'open', 'open', 'open', 'landed']);
      return { ok: true };
    },
  },
  {
    id: 'REVIEW-LOOP-READS-OPEN-FIRST-NONE-OPEN',
    title: 'With no open head waiting, landed ones take all eight places',
    async run({ universeRoot }) {
      deepStrictEqual(await loop(universeRoot, { open: 0, landed: 20, places: 8 }).tick(), Array(8).fill('landed'));
      return { ok: true };
    },
  },
  {
    id: 'REVIEW-LOOP-READS-OPEN-FIRST-SECOND-READING',
    title: 'Heads that wait only for a second reading start before the other GREEN heads, and a landed reading keeps its place',
    async run({ universeRoot }) {
      // The newest two of the twenty: without the class they would start last.
      const w = loop(universeRoot, { open: 20, landed: 20, places: 4, second: [OPEN + 18, OPEN + 19] });
      await w.tick();
      deepStrictEqual(w.started, [OPEN + 18, OPEN + 19, OPEN, LANDED]);
      return { ok: true };
    },
  },
  {
    id: 'REVIEW-LOOP-READS-OPEN-FIRST-LONG-QUEUE',
    title: 'An open GREEN head behind 300 older landed asks is measured and started in the first round',
    async run({ universeRoot }) {
      // The round has time to measure about ten of the 301 waits.
      const w = loop(universeRoot, { open: 1, landed: 300, places: 4, measureCostsMs: loadTickBudgetPolicy('review-loop').budgetMs / 12 });
      await w.tick();
      deepStrictEqual(w.started[0], OPEN);
      return { ok: true };
    },
  },
];
