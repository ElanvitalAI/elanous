import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decideReviewPlacement, livePlacementDeps, placementRoom } from '../../../agent-substrate/review-placement.js';
import { writeHostFacts } from '../../../guardian-agent/hosts.js';
import { thisHost } from '../../../kit/brain-door/live.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

type Row = { host: string; load1: number; mem: number; disk: number; tags: string[]; cap?: number };
/** The real placement doors over a synthetic fleet: which hosts the loop may start a review on, and how many reviews fit. */
function reviewRoom(root: string, fleet: Row[], reviewCap: Record<string, number>) {
  const seat = join(root, 'seat');
  mkdirSync(join(seat, 'RES-INFRA'), { recursive: true });
  writeFileSync(join(seat, 'RES-INFRA', 'POOL-CAPS.json'), JSON.stringify({ review_cap: { origin: 0, ...reviewCap } }));
  const prior = { RESOURCE_FACTS_LEDGER: process.env.RESOURCE_FACTS_LEDGER, ELANOUS_SEAT_STATE: process.env.ELANOUS_SEAT_STATE };
  const ledgerPath = resourceLedgerPath(root);
  Object.assign(process.env, { RESOURCE_FACTS_LEDGER: ledgerPath, ELANOUS_SEAT_STATE: seat });
  try {
    for (const { host, tags } of fleet) writeHost({ op: 'add', host, by: 'GUARDIAN', health: 'ready', reason: 'Synthetic review room', addTags: tags }, { ledgerPath });
    writeHostFacts(fleet.map(({ host, load1, mem, disk }) => ({ host, reachable: true, load1, ncpu: 16, memAvailGb: mem, diskFreeMb: disk * 1024 })), new Date(), ledgerPath);
    const refused: string[] = [];
    for (const { host, cap } of fleet) if (cap !== undefined) {
      const wrote = writeHost({ op: 'set', host, by: 'GUARDIAN', reason: 'Synthetic review cap', capacity: { review_cap: cap } }, { ledgerPath });
      if (wrote.result !== 'applied') refused.push(host);
    }
    const { hosts, localCap } = livePlacementDeps(root, { loopRoute: 'review' }).hosts();
    const place = gatePlacement(Date.now(), { event() {} }, root);
    const decided = decideReviewPlacement({ localHost: 'origin', localCap: 0, hosts, env: {} as NodeJS.ProcessEnv, hostsTriedMax: 9 }, place);
    return { localCap, caps: Object.fromEntries(hosts.map(h => [h.host, h.cap])), refused, room: placementRoom({ localHost: 'origin', hosts }, place),
      placed: decided.kind === 'remote' ? [...decided.hosts].sort() : [] };
  } finally {
    for (const [k, v] of Object.entries(prior)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** 출처: 12-22 14:13 KST — the review route held msb1 and minim5, both over the load line, so every review the loop started ended
 *  «mshq: review cap 0» while signed-in hand hosts sat free (starts per hour 16 → 4). The review_cap table predates those hosts. */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'REVIEW-ROOM-OWN-LOGIN-PROOF', title: 'The review loop finds room on signed-in hand hosts, also one the review cap table does not name',
  async run(ctx) {
    const got = reviewRoom(join(ctx.universeRoot, 'review-room'), [
      { host: 'hand-new', load1: 1, mem: 64, disk: 88, tags: ['role:hand'] }, { host: 'hand-capped', load1: 2, mem: 64, disk: 88, tags: ['role:hand'] },
      { host: 'gate-free', load1: 1, mem: 64, disk: 88, tags: ['role:gate'] }, { host: 'spot-free', load1: 1, mem: 64, disk: 88, tags: ['role:hand', 'billing:spot'] },
    ], { 'hand-capped': 3 });
    ctx.recorder.event('review.room', got);
    return same(got.placed, ['hand-capped', 'hand-new']) && got.caps['hand-new'] === 1 && got.caps['hand-capped'] === 3 ? { ok: true } : { ok: false, diff: JSON.stringify(got) };
  },
}, {
  // 출처: 12-23 06:27 KST — msb1 (load 54.7 of 32) and minim5 (33 of 18) gave 0 review room, because tests and type checks loaded their CPUs.
  // No review started for 30 minutes while 214 waited. A running review used 0.2 % of a CPU.
  id: 'REVIEW-ROOM-BY-CAP', title: 'A server busy with tests still takes reviews up to its cap; one short of memory or disk takes none',
  async run(ctx) {
    const got = reviewRoom(join(ctx.universeRoot, 'review-room-by-cap'), [
      { host: 'busy-cpu', load1: 40, mem: 256, disk: 88, tags: ['role:review'] },
      { host: 'busy-ledger', load1: 40, mem: 256, disk: 88, tags: ['role:review'], cap: 2 },
      { host: 'closed-ledger', load1: 1, mem: 256, disk: 88, tags: ['role:review'], cap: 0 },
      { host: 'one-by-memory', load1: 1, mem: 20, disk: 88, tags: ['role:review'] },
      { host: 'low-memory', load1: 1, mem: 2, disk: 88, tags: ['role:review'] },
      { host: 'busy-low-memory', load1: 40, mem: 2, disk: 88, tags: ['role:review'] },
      { host: 'low-disk', load1: 1, mem: 256, disk: 1, tags: ['role:review'] },
    ], { 'busy-cpu': 4, 'busy-ledger': 8, 'closed-ledger': 8, 'one-by-memory': 8, 'low-memory': 8, 'busy-low-memory': 8, 'low-disk': 8 });
    // A review started by hand reads this host's own cap by the same rule.
    const own = (n: number, pool: number, cap: number) => reviewRoom(join(ctx.universeRoot, `review-own-${n}`),
      [{ host: thisHost(), load1: 1, mem: 256, disk: 88, tags: ['role:review'], cap }], { [thisHost()]: pool }).localCap;
    const local = [own(1, 3, 0), own(2, 0, 2)];
    ctx.recorder.event('review.room', { ...got, local });
    // 4 + 2 by cap, and one more on the host whose memory holds one
    return same(got.placed, ['busy-cpu', 'busy-ledger', 'one-by-memory']) && got.room === 7 && same(local, [0, 2]) && !got.refused.length ? { ok: true } : { ok: false, diff: JSON.stringify({ ...got, local }) };
  },
}];
