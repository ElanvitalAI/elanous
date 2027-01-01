// DEVICE-SHORTAGE-IS-TOLD-REST-C1 — Judge-butler notifies device owners once per day with waiting features and since timestamps
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { butlerHome, fileMemory } from '../../../judge-butler/memory.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { reviewFleet } from '../../../kit/review-loop/fleet.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40);
const T0 = Date.parse('2027-01-04T01:00:00.000Z');
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const DEVICE_FAILURE = 'REVIEW fleet unavailable for device-REAL';

const prFact = (pr: number, cell: string): [number, PrFacts] => [
  pr,
  {
    pr,
    merged: true,
    landedHead: HEAD,
    files: ['src/app/feature.ts'],
    securityFindings: [],
    receipt: null,
    binding: {
      declared: [cell],
      title: [],
      branch: [],
      pipeline: [],
      selfDeclared: true,
      evidence: [],
    },
  },
];

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DEVICE-SHORTAGE-IS-TOLD-REST-C1',
    title: 'Judge-butler notifies device owners once per day with waiting features and since timestamps',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'butler-device-shortage');
      mkdirSync(root, { recursive: true });
      const cells: CellIn[] = [
        {
          id: 'REAL-DEVICE-A',
          status: 'yellow',
          owner: 'UX/desktop',
          title: 'Real-device login check',
          doneCriterion: 'Verify on physical device',
          evidence: '#101',
        },
        {
          id: 'REAL-DEVICE-B',
          status: 'yellow',
          owner: 'UX',
          title: 'Real-device push check',
          doneCriterion: 'Confirm on real-device build',
          evidence: '#102',
        },
        {
          id: 'REAL-DEVICE-C',
          status: 'yellow',
          title: 'Unowned physical device check',
          doneCriterion: 'Run on real device',
          evidence: '#103',
        },
        {
          id: 'NON-DEVICE-D',
          status: 'yellow',
          owner: 'TC',
          title: 'Regular unit check',
          doneCriterion: 'Completion evidence: bun test src/app/feature.test.ts',
          evidence: '#104',
        },
      ];
      const facts = new Map<number, PrFacts>([
        prFact(101, 'REAL-DEVICE-A'),
        prFact(102, 'REAL-DEVICE-B'),
        prFact(103, 'REAL-DEVICE-C'),
        prFact(104, 'NON-DEVICE-D'),
      ]);
      const posts: Array<{ key: string; to: string; body: string; kind: string | undefined }> = [];
      const tick = (atMs: number) =>
        runTick(
          {
            now: new Date(atMs),
            version: '0.4.34',
            cells,
            prFacts: facts,
            holds: [],
            blocks: [],
            hands: [],
          },
          {
            memory: fileMemory(root),
            merged: new Set([101, 102, 103, 104]),
            readCell: id => cells.find(c => c.id === id) ?? null,
            freshFacts: () => facts,
            sign: () => {
              throw new Error('Unexpected board signature');
            },
            expireHolds: () => [],
            answerHand: () => null,
            escalateHand: () => null,
            post: (key, to, body, kind) => {
              posts.push({ key, to, body, kind });
              return posts.length;
            },
          },
        );

      // Day 1 at T0: deviceTopics notifies UX (with A & B) and OP (with C), including since timestamp
      const r0 = await tick(T0);
      const day1Posts = posts.filter(p => p.key.startsWith('device-shortage:'));
      ctx.recorder.event('day1-tick', { deviceTopics: r0.deviceTopics, day1Posts });
      if (JSON.stringify(r0.deviceTopics) !== JSON.stringify(['REAL-DEVICE-A', 'REAL-DEVICE-B', 'REAL-DEVICE-C'])) {
        return simWorldFailure(`unexpected deviceTopics: ${JSON.stringify(r0.deviceTopics)}`, 'device-topics-mismatch');
      }
      if (day1Posts.length !== 2) {
        return simWorldFailure(
          `expected 2 device-shortage notifications on day 1, got ${day1Posts.length}`,
          'missing-daily-device-owner-notification',
        );
      }
      const ux1 = day1Posts.find(p => p.to === 'UX');
      const op1 = day1Posts.find(p => p.to === 'OP');
      const t0Iso = new Date(T0).toISOString();
      if (!ux1 || !ux1.body.includes('REAL-DEVICE-A') || !ux1.body.includes('REAL-DEVICE-B') || !ux1.body.includes(t0Iso) || ux1.body.includes('NON-DEVICE-D')) {
        return simWorldFailure(`UX day1 notification missing expected features/since: ${ux1?.body ?? 'none'}`, 'ux-notification-content-mismatch');
      }
      if (!op1 || !op1.body.includes('REAL-DEVICE-C') || !op1.body.includes(t0Iso)) {
        return simWorldFailure(`OP day1 notification missing expected feature/since: ${op1?.body ?? 'none'}`, 'op-notification-content-mismatch');
      }

      // Within 24h (T0 + 1h and T0 + 23h): no duplicate notifications
      await tick(T0 + HOUR_MS);
      await tick(T0 + 23 * HOUR_MS);
      const sameDayPosts = posts.filter(p => p.key.startsWith('device-shortage:'));
      if (sameDayPosts.length !== 2) {
        return simWorldFailure(`expected still 2 notifications within 24h, got ${sameDayPosts.length}`, 'duplicate-same-day-notification');
      }

      // Day 2 (T0 + 24h): notifies again once per day, still showing original T0 since timestamp
      await tick(T0 + DAY_MS);
      const day2Posts = posts.filter(p => p.key.startsWith('device-shortage:'));
      if (day2Posts.length !== 4) {
        return simWorldFailure(`expected 4 total notifications on day 2, got ${day2Posts.length}`, 'missing-day2-notification');
      }
      const ux2 = day2Posts.slice(2).find(p => p.to === 'UX');
      if (!ux2 || !ux2.body.includes(t0Iso)) {
        return simWorldFailure(`UX day2 notification lost original since ${t0Iso}: ${ux2?.body ?? 'none'}`, 'day2-since-mismatch');
      }

      // Day 3 (T0 + 48h): once OP's cell is green, only UX is notified
      cells[2] = { ...cells[2]!, status: 'green' };
      await tick(T0 + 2 * DAY_MS);
      const day3Posts = posts.filter(p => p.key.startsWith('device-shortage:')).slice(4);
      if (day3Posts.length !== 1 || day3Posts[0]!.to !== 'UX') {
        return simWorldFailure(`expected only UX notification on day 3, got ${JSON.stringify(day3Posts)}`, 'resolved-topic-still-notified');
      }

      // E1: reviewFleet still does NOT emit the removed false alarm "REVIEW fleet unavailable for device-REAL"
      const fleetRoot = join(ctx.universeRoot, 'fleet-e1');
      mkdirSync(butlerHome(fleetRoot), { recursive: true });
      writeFileSync(
        join(butlerHome(fleetRoot), 'last-tick.json'),
        JSON.stringify({
          at: new Date(T0 - 60_000).toISOString(),
          level: 'live',
          queue: [{ cell: 'REAL-DEVICE-A', since: t0Iso, lane: 'butler' }],
          deviceTopics: ['REAL-DEVICE-A'],
          fleetGoals: [],
        }),
      );
      const plan = reviewFleet(fleetRoot, T0, [{ since: t0Iso }], 0, () => ({ review: [], judge: [] }), 0);
      if (plan) await plan.act();
      const falseAlarms = failures(fleetRoot).filter(f => f.line === DEVICE_FAILURE && f.closed === undefined);
      if (falseAlarms.length !== 0) {
        return simWorldFailure(`false alarm reopened: ${JSON.stringify(falseAlarms)}`, 'false-alarm-reopened');
      }

      ctx.recorder.event('all-checks-passed', {
        day1: 2,
        sameDay: 2,
        day2: 4,
        day3: 1,
        falseAlarms: 0,
      });
      return { ok: true };
    },
  },
];
