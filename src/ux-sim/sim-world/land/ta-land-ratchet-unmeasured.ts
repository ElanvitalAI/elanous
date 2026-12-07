import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ratchetEnv } from '../../../cli/land-graph-cli.js';
import { readLedger, tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { ratchetUnmeasuredPolicy } from '../../../land-graph/red-receipt.js';
import type { SimWorldScenario } from '../types.js';

// Done when: Eight unmeasured preflights rotate hosts, honor backoff, and recover on the same head.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TA-LAND-LAND-RATCHET-UNMEASURED',
  title: 'Landing recovers from repeated unmeasured ratchet preflights',
  async run({ recorder, universeRoot }) {
    const policy = ratchetUnmeasuredPolicy();
    const minute = 60_000;
    const incidentRepeats = 8; // Source: #42247 incident and board cell.
    const world = {
      lane: ['sim-lane-a', 'sim-lane-b', 'sim-lane-c'],
      now: Date.parse('2026-12-03T12:00:00Z'),
      reachable: false,
      merged: false,
    };
    const author = 'sim-author';
    const pr: PrInfo = {
      number: 101, head: 'ab'.repeat(20), base: 'main', draft: false, state: 'OPEN',
      title: 'Synthetic landing candidate', author, files: ['src/example.ts'],
      headRef: 'sim/candidate', createdAt: new Date(world.now).toISOString(),
    };
    const orgPath = join(universeRoot, 'federation.yaml');
    writeFileSync(orgPath, 'org:\n  duties:\n    landing: OP\n    veto: JUD\n');
    const attempts: Array<{ head: string; attempt: number | undefined; host: string | undefined }> = [];
    const posts: Array<{ to: string | string[]; body: string }> = [];
    const deps: LandDeps = {
      now: () => new Date(world.now),
      stateRoot: universeRoot,
      mode: 'live',
      synthetic: true,
      slots: 1,
      org: { path: orgPath },
      listPrs: async () => [pr],
      prNow: async () => ({ ...pr, state: world.merged ? 'MERGED' : 'OPEN' }),
      receipt: () => ({
        dir: join(universeRoot, 'receipt'), head: pr.head, host: world.lane[0]!,
        rawDir: '', focused: ['src/example.test.ts'], focusedExit: 0,
      }),
      olderReceiptHead: () => null,
      focused: () => ({ pass: 1, fail: 0 }),
      security: () => [],
      staleRevert: () => ({ ok: true }),
      land: async (candidate, _receipt, _why, ctx) => {
        // This PR holds the first slot in each tick, so the per-tick lane offset is zero.
        const attempt = ctx?.ratchetAttempt;
        const host = ratchetEnv(world.lane, attempt ?? 0).LAND_RATCHET_HOST;
        attempts.push({ head: candidate.head, attempt, host });
        recorder.event('ratchet-preflight', { attempt, host, reachable: world.reachable });
        if (!world.reachable) {
          return { rc: 6, text: `RATCHET_PREFLIGHT result=unmeasured reason=host-not-allowed:${host}\nSTOP preflight rc=2` };
        }
        world.merged = true;
        return { rc: 0, text: 'RATCHET_PREFLIGHT result=passed' };
      },
      post: (to, body) => { posts.push({ to, body }); },
      record: () => {},
    };

    const waits: Array<{ action: string | undefined; cls: string | undefined; extraAttempts: number }> = [];
    for (let i = 0; i < incidentRepeats; i++) {
      await tickLand(deps);
      if (i + 1 >= policy.retries) {
        const before = attempts.length;
        world.now += minute;
        const { decisions } = await tickLand(deps);
        waits.push({ action: decisions[0]?.action, cls: decisions[0]?.cls, extraAttempts: attempts.length - before });
        world.now += (policy.backoffMin - 1) * minute;
      } else {
        world.now += minute;
      }
    }
    world.reachable = true;
    const { landed } = await tickLand(deps);
    const rows = readLedger(universeRoot);
    const refusals = rows.filter(row => row.event === 'refused');
    const cards = rows.filter(row => row.event === 'card');
    const checks = [
      {
        name: 'same-head host rotation',
        actual: attempts,
        expected: Array.from({ length: incidentRepeats + 1 }, (_, attempt) => ({
          head: pr.head, attempt, host: world.lane[attempt % world.lane.length],
        })),
      },
      {
        name: 'backoff consumes no landing slots',
        actual: waits,
        expected: Array.from({ length: incidentRepeats - policy.retries + 1 }, () => ({
          action: 'wait', cls: 'ratchet-unmeasured', extraAttempts: 0,
        })),
      },
      {
        name: 'unmeasured attempts stay transient and escalate once',
        actual: { classes: refusals.map(row => row.cls), cards: cards.map(row => row.cls), authorPosts: posts.filter(post => post.to.includes(author)).length },
        expected: { classes: Array(incidentRepeats).fill('ratchet-unmeasured'), cards: ['ratchet-unmeasured'], authorPosts: 0 },
      },
      { name: 'landing after preflight recovery', actual: landed, expected: [pr.number] },
    ];
    for (const check of checks) {
      recorder.event('done-when', { ...check, pass: isDeepStrictEqual(check.actual, check.expected) });
    }
    const failed = checks.find(check => !isDeepStrictEqual(check.actual, check.expected));
    return failed ? { ok: false, reason: failed.name, diff: JSON.stringify(failed) } : { ok: true };
  },
}];
