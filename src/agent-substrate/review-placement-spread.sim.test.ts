import { reviewWorld } from './review-placement.fixture.js';
// REVIEW-PLACEMENT-SPREAD (12-07 01:2x P0) — literal scene: REVIEW-LOOP started 5–6 reviews in one tick; every one read the same
// load1 (load lags a burst) and went to minim5, which the guardian then held at 2.02/cpu while msb1 sat at 0.40/cpu. The order now adds
// the reviews this HQ already placed on a host (its own ssh processes ÷ review_cap) and skips a host whose placed reviews fill its cap.
// No shadow mode.
import { afterAll, describe, expect, test } from 'bun:test';
import { decideReviewPlacement, placedReviewsByHost, type PlacementHost } from './review-placement.js';

const base = { localHost: 'mshq', localCap: 0, env: {}, hostsTriedMax: 3 };
// 01:0x HQ resource facts (POOL-CAPS review_cap · load1 · ncpu)
const hosts = (inflight: Record<string, number>): PlacementHost[] => [
  { host: 'msb1', cap: 16, load1: 19.2, ncpu: 32, inflight: inflight['msb1'] ?? 0 }, // 출처: #43218 12-07 01:0x HQ resource facts scene (POOL-CAPS review_cap · load1 · ncpu)
  { host: 'minim5', cap: 8, load1: 9.0, ncpu: 18, inflight: inflight.minim5 ?? 0 }, // 출처: #43218 12-07 01:0x HQ resource facts scene (POOL-CAPS review_cap · load1 · ncpu)
  { host: 'mbp', cap: 9, load1: 21.8, ncpu: 18, inflight: inflight.mbp ?? 0 }, // 출처: #43218 12-07 01:0x HQ resource facts scene (POOL-CAPS review_cap · load1 · ncpu)
  { host: 'spot-aws-12062350-t7ah', cap: null, load1: 1.45, ncpu: 8 },
];
afterAll(reviewWorld(hosts({})));
const first = (inflight: Record<string, number>) => { const p = decideReviewPlacement({ ...base, hosts: hosts(inflight) }); return p.kind === 'remote' ? p.hosts[0] : p.kind; };

describe('review placement spreads a burst', () => {
  test('a burst of 6: the first goes to the least loaded, the next ones move as its placed count grows', () => {
    const placed: Record<string, number> = {};
    const picks: string[] = [];
    for (let i = 0; i < 6; i++) { const h = first(placed)!; picks.push(h); placed[h] = (placed[h] ?? 0) + 1; }
    expect(picks[0]).toBe('minim5');                                   // 0.50/cpu < msb1 0.60/cpu
    expect(new Set(picks).size).toBeGreaterThan(1); // 출처: #43218 12-07 01:0x HQ resource facts scene (POOL-CAPS review_cap · load1 · ncpu)
    expect(picks.filter((h) => h === 'msb1').length).toBeGreaterThan(0); // 출처: #43218 12-07 01:0x HQ resource facts scene (POOL-CAPS review_cap · load1 · ncpu)
  });
  test('a host whose placed reviews fill its review_cap is skipped', () => {
    const p = decideReviewPlacement({ ...base, hosts: hosts({ minim5: 8 }) }); // 출처: #43218 12-07 01:0x HQ resource facts scene (POOL-CAPS review_cap · load1 · ncpu)
    expect(p.kind === 'remote' && p.hosts.includes('minim5')).toBe(false);
  });
  test('no inflight (old callers) → the load order as before · a spot without review_cap never gets a body', () => {
    const p = decideReviewPlacement({ ...base, hosts: hosts({}).map(({ inflight: _drop, ...h }) => h) });
    expect(p.kind === 'remote' && p.hosts).toEqual(['minim5', 'msb1', 'mbp']);
  });
});

describe('placedReviewsByHost — this HQ\'s own ssh review bodies', () => {
  test('counts ssh … <host> … ELANOUS_REVIEW_PLACED=1 … self review per host; ignores everything else', () => {
    const ps = [
      'COMMAND',
      `ssh -T -o BatchMode=yes -o ConnectTimeout=5 minim5 cd "$HOME/elanous-hq/repo.git" && ELANOUS_REVIEW_PLACED=1 ELANOUS_REVIEW_OVERCAP_ALLOW='' "$HOME/.local/share/elanous/bin/elanous" --config-dir "$HOME/.elanous" self review '41935' '--json'`,
      `ssh -T -o BatchMode=yes -o ConnectTimeout=5 minim5 cd x && ELANOUS_REVIEW_PLACED=1 elanous self review '41102' '--json'`,
      `ssh -T -o BatchMode=yes -o ConnectTimeout=5 msb1 cd x && ELANOUS_REVIEW_PLACED=1 elanous self review '42321' '--json'`,
      'ssh -T msb1 uptime',
      '/bin/bash -c ssh minim5 ELANOUS_REVIEW_PLACED=1 self review 1',
    ].join('\n');
    expect(Object.fromEntries(placedReviewsByHost(ps))).toEqual({ minim5: 2, ['msb1']: 1 }); // 출처: #43218 12-07 01:0x HQ resource facts scene (POOL-CAPS review_cap · load1 · ncpu)
  });
});
