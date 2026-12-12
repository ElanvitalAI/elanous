// WORK-NEXT-NO-SIDE-LS-CHILD — work next 한 번에 bun 자식 0 · 손 여럿의 pull 이 한 번의 in-process 패널 읽기를 나눠 씀 · 결과는 옛 side ls 경로와 같음
// S (12-12 02:50 KST): HQ load 54 · every `work next` spawned `eln side ls --json` (a 2nd bun boot) · 1,190 pulls / 58 min.
// The scene drives the real cache (src/kit/work-pull/panes-cache.ts) with the shipped policy against a fake federation
// list in the universe root: 31 hands pulling once every ~55 s for 10 min (the 12-12 cadence) — the federation is read
// in process at most once per ttl (never a child), and the owners' activity it yields equals the old child's.
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WORK-NEXT-NO-SIDE-LS-CHILD',
    title: "work next 한 번에 bun 자식 0 · 손 여럿의 pull 이 한 번의 in-process 패널 읽기를 나눠 씀 · 결과는 옛 side ls 경로와 같음",
    async run(ctx) {
      const { primePanes, panesForWalk, resetPanesRefreshForTest } = await import('../../../kit/work-pull/panes-cache.js');
      const { loadPullPolicy } = await import('../../../kit/work-pull/policy.js');
      const { parsePanes } = await import('../../../steward/space/sources.js');
      const policy = loadPullPolicy().panesCache!;
      const path = join(ctx.universeRoot, 'steward', 'work-next-panes.json');
      const t0 = 1_800_000_000_000;
      const hands = Array.from({ length: 31 }, (_, i) => `HAND-${String(i + 1).padStart(2, '0')}`);
      const listing = { hosts: [{ name: 'hq', reach: 'local' }], panes: hands.map((seat, i) => ({ seat, activityState: i % 3 ? 'idle' : 'working', lastEventAtMs: t0 - i * 1_000, host: 'hq' })) };
      let reads = 0;
      let t = t0;
      const fetch = async () => { reads++; return listing; };
      resetPanesRefreshForTest();
      // 10 min · each hand every 55 s (phase-spread) → the CLI door primes, the walk reads.
      const pulls: number[] = [];
      for (const [i, _] of hands.entries()) for (let at = (i * 55_000) / hands.length; at < 600_000; at += 55_000) pulls.push(at);
      pulls.sort((a, b) => a - b);
      let walkNull = 0;
      for (const at of pulls) {
        t = t0 + at;
        await primePanes(policy, { path, fetch, now: () => t });
        if (panesForWalk(policy, { path, fetch, now: () => t }) === null) walkNull++;
      }
      // The real walk context (board-walk-live liveWorkNextContext().active()) at the external-process boundary: every
      // node:child_process call is recorded while it reads owners' activity from the shared file.
      const { liveWorkNextContext } = await import('../../../kit/work-pull/board-walk-live.js');
      const { panesCachePath } = await import('../../../kit/work-pull/panes-cache.js');
      const fs = await import('node:fs');
      const live = panesCachePath();
      // The sim universe's own instance root — never the operating one (refuse rather than touch it).
      const { prodInstanceRoot } = await import('../../../instance/resolve.js');
      // The sim run's state dir (a temp dir) — never under the home dir where operating instances live.
      const { homedir } = await import('node:os');
      const { resolve, sep } = await import('node:path');
      if (live === panesCachePath(prodInstanceRoot()) || resolve(live).startsWith(resolve(homedir()) + sep)) return { ok: false, diff: live, reason: 'the pane file is not in an isolated sim state dir' };
      ctx.recorder.event('instance-root', { live, universeRoot: ctx.universeRoot });
      fs.mkdirSync(join(live, '..'), { recursive: true });
      const cp = require('node:child_process') as Record<string, (...a: unknown[]) => unknown>;
      const names = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const;
      const orig = Object.fromEntries(names.map((n) => [n, cp[n]]));
      const calls: string[] = [];
      let liveActive: ReadonlyMap<string, number> | null = null;
      const wallNow = Date.now();
      fs.writeFileSync(live, JSON.stringify({ atMs: wallNow, body: listing }));
      try {
        for (const n of names) cp[n] = (...a: unknown[]) => { calls.push(`${n} ${JSON.stringify(a.slice(0, 2)).slice(0, 120)}`); return orig[n]!(...a); };
        liveActive = liveWorkNextContext(wallNow).active();
      } finally {
        for (const n of names) cp[n] = orig[n]!;
        // the file stays: it is this sim run's own state dir (seeds may run side by side on it — never remove it under them)
      }
      const { readPanesCache } = await import('../../../kit/work-pull/panes-cache.js');
      const probe = readPanesCache(live, Date.now());
      ctx.recorder.event('live-walk-active', { seats: liveActive?.size ?? null, childCalls: calls });
      const childPrinted = { viewer: { terminal: { cols: 200, rows: 50 } }, ...listing, loops: [{ seat: 'LOOP-X' }] };
      const same = JSON.stringify(parsePanes(listing, t0)) === JSON.stringify(parsePanes(childPrinted, t0));
      ctx.recorder.event('simkit.metric', { name: 'work_next_pulls', value: pulls.length });
      ctx.recorder.event('simkit.metric', { name: 'federation_reads', value: reads });
      ctx.recorder.event('simkit.metric', { name: 'child_process_calls', value: calls.length });
      ctx.recorder.event('pulls', { pulls: pulls.length, reads, walkNull, same, ttlMs: policy.ttlMs });
      // 10 min / 30 s ttl → at most 21 in-process reads (vs one child per pull before: ~340).
      const ok = pulls.length >= 300 && reads <= 21 && reads >= 1 && walkNull === 0 && same && policy.ttlMs === 30_000 // 출처: #45454 (31 hands × 10 min · ttl 30 s)
        && calls.length === 0 && liveActive?.size === hands.length;
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ pulls: pulls.length, reads, walkNull, same, childCalls: calls, liveSeats: liveActive?.size ?? null, probeAge: probe?.ageMs ?? null, live }), reason: 'pulls did not share the pane read' };
    },
  },
];
