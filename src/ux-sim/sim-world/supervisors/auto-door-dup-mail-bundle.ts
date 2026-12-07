import { decideThroughput, executeThroughput, type ThroughputActuators, type ThroughputSnapshot } from '../../../loops/throughput-controller.js';
import { seatAssign, type SeatAssignDeps } from '../../../seat/seat-assign.js';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import type { SimWorldScenario } from '../types.js';

const now = '2026-12-07T00:00:00Z';

async function replayAssignment() {
  const hand = 'HAND-SIM-A';
  let cell: ChecklistItem = {
    id: 'SIM-CELL', title: 'Synthetic assignment', status: 'yellow', priority: 'P1',
    updatedAt: now, updatedBy: 'OP',
  };
  let mail: { id: number; atMs: number; answered: boolean } | null = null;
  let posts = 0;
  let writes = 0;
  let wakes = 0;
  const deps: SeatAssignDeps = {
    now: () => new Date(now),
    coordinators: () => ({ hq: 'OP', spaces: [] }),
    federationSeats: () => new Set([hand]),
    findCell: () => ({ item: cell, version: '0.4.7' }),
    writers: () => [],
    assign: (_version, _id, owner) => {
      writes++;
      const from = cell.owner ?? null;
      cell = { ...cell, owner };
      return { from, outcome: 'assigned' };
    },
    post: () => {
      mail = { id: ++posts, atMs: Date.parse(now), answered: false };
      return mail;
    },
    recentAssign: (seat, id, since) => seat === hand && id === cell.id && mail && mail.atMs >= since ? mail : null,
    wake: async () => { wakes++; return { result: 'injected' }; },
    pool: () => ({ hosts: [], scope: 'simulation', source: 'code-default' }),
  };
  const input = { seat: hand, cellId: cell.id, actor: 'OP' };
  const first = await seatAssign(input, deps);
  const replay = await seatAssign(input, deps);
  return { posts, writes, wakes, reused: first.ok && replay.ok && replay.already === true && replay.mailId === first.mailId };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AUTO-DOOR-DUP-MAIL-BUNDLE',
  title: 'Repeated assignment and seven pregate events produce one mail each',
  async run(ctx) {
    const assignment = await replayAssignment();
    const recipient = 'HAND-SIM-A';
    const prs = Array.from({ length: 7 }, (_, i) => i + 100);
    const snapshot: ThroughputSnapshot = {
      now, version: '0.4.7', throughputCards: 1, targets: { landsPerH: 10, greensPerH: 10 },
      landsLastHour: 0, graphLandsLastHour: 0, greensLastHour: 10, readyCells: 12,
      judgeReady: [], landsWithoutCell: 0, churn: [], hands: null, frozen: [],
      land: { readyToLand: 0, slots: 6, mode: 'live', lastTickAgeMin: 1, avgTickMin: 10 },
      pregateHosts: ['sim-runner'], receipts: [],
      awaitingPregate: prs.map(pr => ({ pr, sinceMin: 90 })),
      openPrs: prs.map(pr => ({ pr, head: 'a'.repeat(40), draft: false, author: 'synthetic-author', files: [] })),
    };
    const verdict = decideThroughput(snapshot);
    const cards: { to: string; body: string }[] = [];
    const sent = new Set<string>();
    const actuator: ThroughputActuators = {
      card: (to, body) => { cards.push({ to, body }); return String(cards.length); },
      routeUnseated: () => ({ seat: recipient }),
      sentKeys: () => new Set(sent),
      record: row => { if (Array.isArray(row.mail)) sent.add(String(row.key)); },
    };
    const first = await executeThroughput(verdict, actuator, 'live');
    const replay = await executeThroughput(verdict, actuator, 'live');
    const evidence = { assignment, cards, first, replay };
    ctx.recorder.event('sup:auto-door-dup-mail-bundle', evidence);
    const ok = assignment.reused && assignment.posts === 1 && assignment.writes === 1 && assignment.wakes === 1
      && cards.length === 1 && cards[0]?.to === recipient && prs.every(pr => cards[0]?.body.includes(`#${pr} @`))
      && first.length === prs.length && first.every(row => row.status === 'did')
      && replay.length === prs.length && replay.every(row => row.status === 'skip');
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(evidence) };
  },
}];
