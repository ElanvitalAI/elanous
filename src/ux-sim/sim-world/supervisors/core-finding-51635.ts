// CORE-FINDING-51635 — Adjacent transport failures under probe timeout count as one failure.
// Drives the shipped guardian entry point (hostHealthTick · judgeHostHealth · failStreak · readResourceLedger)
// against an isolated observation ledger under ctx.universeRoot.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  failStreak, hostHealthTick, hostObservation, judgeHostHealth, loadHostObservationPolicy,
} from '../../../kit/host-liveness/observations.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import type { WorldHostObservationEvent } from '../../../resource-ledger/world-ledger-events.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

interface CaseSpec {
  readonly id: string;
  readonly name: string;
  readonly failSec: readonly number[];
  readonly okSec: readonly number[];
  readonly expectedStreak: number;
  readonly expectedHealth: 'ready' | 'down';
  readonly expectedWrites: readonly string[];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDING-51635',
    title: 'Adjacent transport failures under probe timeout count as one failure',
    async run(ctx) {
      try {
        const p = loadHostObservationPolicy();
        if (p.probeTimeoutSec !== 10 || p.downAfterConsecutiveFail !== 3 || p.readyHealth !== 'ready' || p.downHealth !== 'down') {
          return simWorldFailure(
            `Policy baseline drifted; expected probeTimeoutSec=10 downAfterConsecutiveFail=3 readyHealth=ready downHealth=down, observed ${JSON.stringify({ probeTimeoutSec: p.probeTimeoutSec, downAfterConsecutiveFail: p.downAfterConsecutiveFail, readyHealth: p.readyHealth, downHealth: p.downHealth })}.`,
          );
        }

        const dir = join(ctx.universeRoot, `core-finding-51635-s${ctx.seed}-${ctx.engine}`);
        mkdirSync(dir, { recursive: true });
        const base = Date.parse('2026-12-22T23:06:00.000Z');
        const obsRow = (sec: number, ok: boolean, host = 'worker', rc?: number): WorldHostObservationEvent => hostObservation({
          host,
          signal: 'probe',
          ok,
          source: 'guardian:lease-probe',
          at: new Date(base + sec * 1000).toISOString(),
          ...(ok ? {} : { rc: rc ?? 255 }),
        });

        const cases: readonly CaseSpec[] = [
          {
            id: 'C1/U1',
            name: 'adjacent-chain-0-9-18-27-36',
            failSec: [0, 9, 18, 27, 36],
            okSec: [-110],
            expectedStreak: 1,
            expectedHealth: 'ready',
            expectedWrites: [],
          },
          {
            id: 'E1',
            name: 'exact-timeout-boundary-0-10-20',
            failSec: [0, 10, 20],
            okSec: [-110],
            expectedStreak: 3,
            expectedHealth: 'down',
            expectedWrites: ['worker:down'],
          },
          {
            id: 'E2',
            name: 'three-chains-separated-by-timeout',
            failSec: [0, 9, 18, 28, 37, 47],
            okSec: [-110],
            expectedStreak: 3,
            expectedHealth: 'down',
            expectedWrites: ['worker:down'],
          },
          {
            id: 'E3',
            name: 'two-chains-one-short',
            failSec: [0, 9, 18, 28, 37],
            okSec: [-110],
            expectedStreak: 2,
            expectedHealth: 'ready',
            expectedWrites: [],
          },
          {
            id: 'E4',
            name: 'ok-resets-prior-streak',
            failSec: [0, 10, 20, 30, 39, 48],
            okSec: [-110, 25],
            expectedStreak: 1,
            expectedHealth: 'ready',
            expectedWrites: [],
          },
        ];

        const failures: string[] = [];
        let completed = 0;

        for (const c of cases) {
          const ledgerPath = join(dir, `${c.name}.jsonl`);
          const lastSec = Math.max(...c.failSec);
          const workerEvents = [
            ...c.okSec.map(s => obsRow(s, true)),
            ...c.failSec.map(s => obsRow(s, false)),
          ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
          const allInitial = [
            ...workerEvents,
            ...['other-a', 'other-b', 'other-c'].map(h => obsRow(lastSec, true, h)),
          ];
          writeFileSync(ledgerPath, `${allInitial.map(r => JSON.stringify(r)).join('\n')}\n`, 'utf8');

          const observedStreak = failStreak(workerEvents, p);
          const now = new Date(base + (lastSec + 5) * 1000);
          const judgement = judgeHostHealth(
            [{ host: 'worker', health: 'ready', reason: null, hq: false }],
            readResourceLedger(ledgerPath) as readonly { event: string }[],
            p,
            now,
          );
          const judgedTargets = judgement.transitions.map(t => `${t.host}:${t.to}`);

          let health = 'ready';
          let probeCalls = 0;
          const writes: string[] = [];
          const runTick = () => hostHealthTick({
            now,
            policy: p,
            rows: () => [{ host: 'worker', health, reason: null, hq: false }],
            events: () => readResourceLedger(ledgerPath) as readonly { event: string }[],
            probe: () => { probeCalls++; return []; },
            record: rows => {
              if (rows.length > 0) appendFileSync(ledgerPath, `${rows.map(r => JSON.stringify(r)).join('\n')}\n`, 'utf8');
            },
            write: (host, to) => { writes.push(`${host}:${to}`); health = to; return health; },
          });

          const report = runTick();
          const firstProbeCalls = probeCalls;
          // Repeated tick on the same state must be idempotent (no duplicate writes or oscillation).
          const repeatReport = runTick();
          const repeatProbeCalls = probeCalls - firstProbeCalls;
          const applied = report.applied.map(t => `${t.host}:${t.to}`);
          const repeatApplied = repeatReport.applied.map(t => `${t.host}:${t.to}`);
          const persisted = readResourceLedger(ledgerPath) as readonly { event: string; host?: string; result?: string }[];
          const actedCount = persisted.filter(e => e.event === 'world-host-cognition' && e.host === 'worker' && e.result === 'acted').length;

          let caseOk = true;
          const expectEq = (label: string, observed: unknown, expected: unknown) => {
            if (JSON.stringify(observed) !== JSON.stringify(expected)) {
              caseOk = false;
              failures.push(`${c.id} ${c.name} ${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`);
            }
          };

          expectEq('failStreak', observedStreak, c.expectedStreak);
          expectEq('judgeHostHealth.commonFailure', judgement.commonFailure, false);
          expectEq('judgeHostHealth.transitions', judgedTargets, c.expectedWrites);
          expectEq('hostHealthTick.probes', firstProbeCalls, 0);
          expectEq('hostHealthTick.probed', report.probed, []);
          expectEq('hostHealthTick.health', health, c.expectedHealth);
          expectEq('hostHealthTick.writes', writes, c.expectedWrites);
          expectEq('hostHealthTick.applied', applied, c.expectedWrites);
          expectEq('hostHealthTick.failed', report.failed.length, 0);
          expectEq('hostHealthTick.repeatApplied', repeatApplied, []);
          expectEq('hostHealthTick.repeatProbes', repeatProbeCalls, c.expectedHealth === 'down' ? 1 : 0);
          expectEq('world-host-cognition.acted', actedCount, c.expectedWrites.length);

          if (caseOk) completed++;
          ctx.recorder.event('core.finding.51635', {
            id: c.id,
            case: c.name,
            failSec: c.failSec,
            observedStreak,
            judgedTargets,
            health,
            writes,
            applied,
            actedCount,
          });
        }

        // Edge checks on failStreak: empty, single failure, non-transport failure in between, malformed timestamp.
        const edgeChecks = {
          empty: failStreak([], p),
          single: failStreak([obsRow(0, false)], p),
          nonTransportGap: failStreak([obsRow(0, false), obsRow(9, false, 'worker', 1), obsRow(18, false)], p),
          invalidTimestamp: failStreak([
            obsRow(0, false),
            { ...obsRow(4, false), at: 'not-a-timestamp' },
            obsRow(9, false),
          ], p),
        };
        const expectedEdges = { empty: 0, single: 1, nonTransportGap: 2, invalidTimestamp: 1 };
        if (JSON.stringify(edgeChecks) !== JSON.stringify(expectedEdges)) {
          failures.push(`E5 failStreak edges: expected ${JSON.stringify(expectedEdges)}, observed ${JSON.stringify(edgeChecks)}.`);
        } else {
          completed++;
        }

        const totalTasks = cases.length + 1;
        ctx.recorder.event('simkit.metric', {
          tasks: totalTasks,
          completed,
          hints: 0,
          calls: 0,
          costUsd: 0,
          timeMs: 41_000,
        });

        return failures.length ? simWorldFailure(failures.join('\n')) : { ok: true };
      } catch (error) {
        return simWorldFailure(`CORE-FINDING-51635 execution error; expected completed verification, observed ${String(error)}.`);
      }
    },
  },
];
