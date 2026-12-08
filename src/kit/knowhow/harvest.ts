import { knowhowField, seatKnowhowCards, type KnowhowCard } from './index.js';
import { oldAgentIds, knowhowSeat } from '../../loop-agent/memory.js';

export type LearnedPacks = Record<string, string>;
interface Observation { host: string; packs: LearnedPacks }
interface LedgerRow { at: string; agent: string; card: string; sources: Array<{ host: string; card: string }> }

const normalized = (text: string) => text.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');
const titleOf = (card: KnowhowCard) => card.title.replace(/\s+\(\d{4}-\d{2}-\d{2}\)$/u, '');
const identity = (card: KnowhowCard) => JSON.stringify([normalized(titleOf(card)), normalized(knowhowField(card, '상황'))]);
const measureOf = (card: KnowhowCard) => knowhowField(card, '재는 명령');
const measured = (card: KnowhowCard, now: Date) => card.status === 'active' && card.verified === true
  && card.verifiedAt !== null && card.verifiedAt <= now && !!measureOf(card) && !/^\(?\s*(없음|none|n\/a|-)\s*\)?$/iu.test(measureOf(card));

export function planHarvest(seeds: LearnedPacks, observations: readonly Observation[], firstCardNumber: number, now: Date) {
  const packs: LearnedPacks = {};
  const rows: LedgerRow[] = [];
  const day = now.toISOString().slice(0, 10);
  for (const [agent, seed] of Object.entries(seeds).sort(([a], [b]) => a.localeCompare(b))) {
    const seat = knowhowSeat(agent);
    const existing = seatKnowhowCards(seed, seat);
    const known = new Set(existing.map(identity));
    const used = new Set(existing.map(card => card.num));
    const groups = new Map<string, { card: KnowhowCard; sources: LedgerRow['sources'] }>();
    for (const { host, packs: learned } of [...observations].sort((a, b) => a.host.localeCompare(b.host))) {
      for (const id of [agent, ...oldAgentIds(agent)]) {
        const body = learned[id];
        if (!body) continue;
        const parsed = [...new Set([seat, knowhowSeat(id), ...oldAgentIds(agent).map(knowhowSeat)])]
          .flatMap(prefix => seatKnowhowCards(body, prefix));
        for (const card of parsed) {
          used.add(card.num);
          if (!titleOf(card) || !knowhowField(card, '상황') || !knowhowField(card, /^처방(?:\(힐링\))?$/u)
            || card.verified === false || (card.status && !['active', 'unproven', 'unverifiable'].includes(card.status))) continue;
          const key = identity(card);
          if (known.has(key)) continue;
          const source = { host, card: card.id };
          const group = groups.get(key);
          if (group) {
            if (measured(card, now) && !measured(group.card, now)) group.card = card;
            group.sources.push(source);
          } else {
            groups.set(key, { card, sources: [source] });
          }
        }
      }
    }
    let number = firstCardNumber;
    const additions: string[] = [];
    for (const [, { card, sources }] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      while (used.has(number)) number++;
      const kid = `K-${seat}-${number++}`;
      const hasMeasure = measured(card, now);
      // Render the recognized fields. A host card cannot introduce extra sections into the repo pack.
      additions.push([
        `## ${kid} ${titleOf(card)}`,
        `- 상황: ${knowhowField(card, '상황')}`,
        `- 처방(힐링): ${knowhowField(card, /^처방(?:\(힐링\))?$/u)}`,
        `- 재는 명령: ${measureOf(card) || '(없음)'}`,
        `- 종류: ${card.kind}`,
        `- 검증: ${hasMeasure ? card.verifiedAt!.toISOString().slice(0, 10) + ' 참' : day + ' 못잼'}`,
        '- 출처: Daily knowhow harvest',
        `- 상태: ${hasMeasure ? 'active' : 'unproven'}`,
      ].join('\n'));
      rows.push({ at: now.toISOString(), agent, card: kid, sources });
    }
    if (additions.length) packs[agent] = [seed.trimEnd(), ...additions].filter(Boolean).join('\n\n') + '\n';
  }
  return { packs, rows };
}

/** One publication call for the whole fleet. Unreachable hosts remain visible and are read again on the next run. */
export function harvestFleet(
  seeds: LearnedPacks, hosts: readonly string[], read: (host: string) => LearnedPacks,
  publish: (plan: ReturnType<typeof planHarvest>, unavailable: string[]) => string, firstCardNumber: number, now: Date,
) {
  const observations: Observation[] = [];
  const unavailable: string[] = [];
  for (const host of new Set(hosts)) {
    try { observations.push({ host, packs: read(host) }); } catch { unavailable.push(host); }
  }
  const plan = planHarvest(seeds, observations, firstCardNumber, now);
  const pr = plan.rows.length ? publish(plan, unavailable) : null;
  return { pr, cards: plan.rows.length, unavailable, readHosts: observations.length };
}
