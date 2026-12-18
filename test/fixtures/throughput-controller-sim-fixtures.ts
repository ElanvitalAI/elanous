import type { ThroughputSnapshot, TpOpenPr, TpRefusal } from '../../src/loops/throughput-controller.js';

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const int = (r: () => number, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
export const NOW = '2026-11-26T14:30:00.000Z';
export const ago = (min: number) => new Date(Date.parse(NOW) - min * 60_000).toISOString();
export const HOT = ['src/els/attach-app.ts', 'src/els/server.ts', 'src/els/elements/index.ts'];

/** A calm world on target — each seed bends one part of it. */
export function base(r: () => number): ThroughputSnapshot {
  return {
    now: NOW, version: '0.3.38', throughputCards: 100, targets: { landsPerH: 10, greensPerH: 10 },
    landsLastHour: int(r, 10, 13), graphLandsLastHour: int(r, 6, 9), greensLastHour: int(r, 10, 12), judgeReady: [], landsWithoutCell: int(r, 0, 3),
    land: { readyToLand: int(r, 0, 1), slots: 2, mode: 'live', lastTickAgeMin: int(r, 1, 8), avgTickMin: 6 },
    churn: [], openPrs: [], awaitingPregate: [], receipts: [{ pr: 40300, head: 'a'.repeat(40), host: 'minim5', at: ago(20), tscExit: 0 }],
    pregateHosts: ['msb1', 'minim5', 'mbp'], hands: { free: [], holdingIdle: [], working: 12 }, frozen: [], readyCells: 30,
  };
}

export function seedWorld(seed: number): ThroughputSnapshot {
  const r = rng(seed * 7919);
  const w = base(r);
  switch (seed) {
    case 1: {
      const n = int(r, 6, 15);
      const prs: TpOpenPr[] = Array.from({ length: n }, (_, i) => ({ pr: 40280 + i, head: `${i}`.padEnd(40, 'c'), author: `TC-H-CX-${(i % 4) + 1}`, draft: false,
        files: [HOT[i % HOT.length]!, ...(r() < 0.5 ? [HOT[(i + 1) % HOT.length]!] : []), `src/els/elements/piece-${i}.ts`] }));
      const churn: TpRefusal[] = prs.flatMap((p, i) => Array.from({ length: i === 0 ? int(r, 2, 5) : int(r, 0, 1) }, () => ({ pr: p.pr, cls: r() < 0.6 ? 'stale-base-revert' : 'merge-conflict', at: ago(int(r, 5, 110)), files: p.files })));
      return { ...w, landsLastHour: int(r, 3, 7), graphLandsLastHour: int(r, 1, 4), churn, openPrs: prs, land: { ...w.land!, readyToLand: int(r, 1, 3) } };
    }
    case 2: {
      const pr = int(r, 40300, 40320);
      return { ...w, landsLastHour: int(r, 2, 6), receipts: [...w.receipts!, { pr, head: 'd'.repeat(40), host: 'minim5', at: ago(int(r, 5, 60)), tscExit: r() < 0.5 ? 134 : 137, author: 'TC-H-CC-2' }] };
    }
    case 3:
      return { ...w, landsLastHour: int(r, 1, 4), graphLandsLastHour: int(r, 1, 3), land: { ...w.land!, readyToLand: int(r, 0, 2) }, awaitingPregate: [{ pr: 40310, sinceMin: 4 }],
        hands: { free: Array.from({ length: int(r, 6, 18) }, (_, i) => `TC-H-POOL-${i + 1}`), holdingIdle: [], working: int(r, 0, 3) }, readyCells: int(r, 0, 3) };
    case 4: {
      const k = int(r, 5, 12);
      return { ...w, greensLastHour: int(r, 0, 1), judgeReady: Array.from({ length: k }, (_, i) => ({ cell: `CELL-${i + 1}`, prs: [40270 + i] })) };
    }
    case 5:
      return { ...w, landsLastHour: int(r, 0, 2), graphLandsLastHour: 0, land: { readyToLand: int(r, 3, 30), slots: 1, mode: 'live', lastTickAgeMin: int(r, 45, 400), avgTickMin: null } };
    default: return w;
  }
}
