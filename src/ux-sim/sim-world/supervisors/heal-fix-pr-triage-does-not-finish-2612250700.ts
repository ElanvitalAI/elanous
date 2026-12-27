// HEAL-FIX-PR-TRIAGE-DOES-NOT-FINISH-2612250700 — Replay PR triage stall and verify unaffected work continues while stalled items time out
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnLand, triageCountOnce, triageRunOnce } from '../../../cli/land-graph-cli.js';
import { observeAxes } from '../../../kit/director-catch/axes.js';
import { livePrTriagePolicy, prAgingPolicyPath, type TriagePr } from '../../../kit/pr-aging/index.js';
import { parseFleetTriagePolicy, type FleetPr } from '../../../kit/pr-aging/fleet-triage.js';
import { runTriageShards } from '../../../kit/pr-aging/triage-run.js';
import { keptReview, parseTriageAnswersPolicy, TriageAnswers } from '../../../kit/pr-aging/triage-answers.js';
import { liveJobPorts, standingJobs } from '../../../kit/pr-triage/node.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sha = (n: number, salt = 'a') => `${salt}${String(n).padStart(4, '0')}`.padEnd(40, '0');
const NOW = Date.parse('2026-12-25T11:00:00.000Z');
const H = 3_600_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HEAL-FIX-PR-TRIAGE-DOES-NOT-FINISH-2612250700',
    title: 'Replay PR triage stall and verify unaffected work continues while stalled items time out',
    async run(ctx) {
      const pol = livePrTriagePolicy();
      if (!pol) return simWorldFailure('pr-aging.yaml triage unreadable');
      const ansPol = parseTriageAnswersPolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
      const fleetPol = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
      const stateRoot = join(ctx.universeRoot, 'state');
      const seatRoot = join(ctx.universeRoot, 'seat');
      const landDir = join(stateRoot, 'land-graph');
      mkdirSync(landDir, { recursive: true });
      mkdirSync(join(stateRoot, 'loop-agents/fed-auditor/catch'), { recursive: true });

      // 1. Replay the recorded stall (26 runs in a row left 413 open PRs unread · 1187 waiting to be sorted · last one sorted 2026-12-25T06:48:33.144Z)
      writeFileSync(join(landDir, 'pr-triage.json'), JSON.stringify({
        at: '2026-12-25T10:55:00.000Z', phase: 'count', unanswered: 413, short_in_a_row: 26,
        kpi: { open_prs: 1187, green_draft_prs: 0, inactive_prs: 0, breaches: [] }, jobs: {},
      }));
      writeFileSync(join(landDir, 'pr-triage.jsonl'),
        JSON.stringify({ at: '2026-12-25T06:48:33.144Z', pr: 99, head: sha(99), cls: 'queue', state: 'readied', why: 'prior' }) + '\n');
      const hits: Array<{ line: string; ref: string; evidence: string }> = [];
      const snapshotPrs = Array.from({ length: 1187 }, (_, i) => ({
        number: 1000 + i, headRefOid: sha(1000 + i), updatedAt: '2026-12-25T06:00:00.000Z',
      }));
      const catchParams: Record<string, number> = {
        period_min: 5, periods: 3, tail_bytes: 1_000_000, triage_silent_min: 120, triage_short_runs: 2,
        open_prs_decrease_per_h: -100, idle_2h_prs: 5000, new_untriaged_prs: 5000, growth: 5000,
        loop_windows_folded_30m: 500, canary_pass_ratio: 0,
      };
      observeAxes(stateRoot, NOW, { count: 1187, prs: snapshotPrs }, 0, k => catchParams[k] ?? 0,
        (line, ref, evidence) => hits.push({ line, ref, evidence }), []);
      const stallHit = hits.find(h => h.line === 'PR triage does not finish');
      ctx.recorder.event('triage.stall-replay', { stallHit });
      if (!stallHit || !stallHit.evidence.includes('26 runs in a row left 413 open PRs unread') || !stallHit.evidence.includes('1187 waiting to be sorted')) {
        return simWorldFailure(`recorded stall not reproduced: ${JSON.stringify(hits)}`);
      }

      // 2. Per-PR isolation in triageInputs: PR #101 throws in review reader, PR #102 (GREEN draft) and #103 (fresh draft) still succeed
      const greenDir = join(pregateLaneDir('PREGATE-GREEN', seatRoot), `102-${sha(102).slice(0, 12)}-host-a`);
      mkdirSync(greenDir, { recursive: true });
      writeFileSync(join(greenDir, 'receipt.json'), JSON.stringify({ pr: 102, head: sha(102), host: 'host-a' }));
      writeFileSync(join(greenDir, 'SUMMARY.json'), JSON.stringify({ status: 'LIGHT_PASS_NOT_FULL_GATE', pr: 102, head: sha(102), host: 'host-a' }));

      const prs: PrInfo[] = [
        { number: 101, head: sha(101), base: 'main', draft: true, state: 'OPEN', title: 'PR 101 stalled', author: 'HAND-1', files: ['src/a.ts'], createdAt: new Date(NOW - 5 * H).toISOString() },
        { number: 102, head: sha(102), base: 'main', draft: true, state: 'OPEN', title: 'PR 102 green', author: 'HAND-1', files: ['src/b.ts'], createdAt: new Date(NOW - 5 * H).toISOString() },
        { number: 103, head: sha(103), base: 'main', draft: true, state: 'OPEN', title: 'PR 103 fresh', author: 'HAND-1', files: ['src/c.ts'], createdAt: new Date(NOW - 5 * H).toISOString() },
      ];
      const times = new Map(prs.map(p => [p.head, NOW - 2 * H] as const));
      const answersPath = join(landDir, 'pr-triage-answers.json');
      const countAnswers = new TriageAnswers(answersPath, { rules: 'r', now: NOW, maxAgeHours: ansPol.maxAgeHours });
      const countReview = keptReview<PrInfo>({
        rests: p => [p.head],
        must: p => { if (p.number === 101) throw new Error('review gate error on #101'); return null; },
        fail: () => false,
      }, countAnswers);
      const counted = await triageCountOnce(
        { stateRoot, now: () => new Date(NOW), listPrs: async () => prs, headTimes: () => times },
        pol,
        { seatRoot, cellOf: () => null, ...countReview, answers: countAnswers },
      );
      const triageJson = JSON.parse(readFileSync(join(landDir, 'pr-triage.json'), 'utf8')) as { unanswered?: number };
      ctx.recorder.event('triage.count-isolated', { kpi: counted.kpi, outcome: counted.outcome, unanswered: triageJson.unanswered });
      if (counted.kpi.open_prs !== 3 || counted.kpi.green_draft_prs !== 1 || triageJson.unanswered !== 1) {
        return simWorldFailure(`count did not isolate #101 and read #102/#103: ${JSON.stringify({ kpi: counted.kpi, unanswered: triageJson.unanswered })}`);
      }
      if (countAnswers.askedAt(101) !== NOW) {
        return simWorldFailure(`failing PR #101 was not deprioritized (askedAt=${countAnswers.askedAt(101)})`);
      }

      // 3. Stalled host (facts route times out) + unaffected PRs still sorted through triageRunOnce
      const readied: number[] = [];
      const runAnswers = new TriageAnswers(answersPath, { rules: 'r', now: NOW + 1000, maxAgeHours: ansPol.maxAgeHours, acts: true });
      const runReview = keptReview<PrInfo>({
        rests: p => [p.head],
        must: p => { if (p.number === 101) throw new Error('review gate error on #101'); return null; },
        fail: () => false,
      }, runAnswers);
      const ran = await triageRunOnce(
        { stateRoot, listPrs: async () => prs, headTimes: () => times },
        pol,
        new Date(NOW + 1000),
        { force: true, enabled: true, started: Date.now() },
        () => ({
          ready(n) { readied.push(n); return { ok: true }; },
          close: () => ({ ok: false }),
          alive: () => false,
          incidents: () => null,
          notifySuperseded: () => ({ ok: true }),
        }),
        {
          board: [],
          queue: join(stateRoot, 'queue'),
          decide: () => ({ choice: 'keep', rationale: 'fixture', confidence: 1 }),
          route: () => ({ status: 'timed-out', exitCode: null, host: 'stalled-host-1', stdout: '' }),
        },
        { seatRoot, cellOf: () => null, ...runReview, answers: runAnswers },
      );
      const logAfterHost = readFileSync(join(landDir, 'pr-triage.jsonl'), 'utf8');
      ctx.recorder.event('triage.host-isolated', { readied, acts: ran.r.acts });
      if (!readied.includes(102)) {
        return simWorldFailure(`stalled host blocked GREEN draft #102 from readying: readied=${readied.join(',')}`);
      }
      if (!logAfterHost.includes('review gate error on #101') || !logAfterHost.includes('facts-failed')) {
        return simWorldFailure('diagnostic signals for failed PR read or stalled host missing from pr-triage.jsonl');
      }

      // 4. Stalled repair job in runTriageShards times out by itself while unaffected PR #102 readies and #103 launches pregate
      const jobRoot = join(ctx.universeRoot, 'job-stall');
      mkdirSync(jobRoot, { recursive: true });
      const fleet: FleetPr[] = [
        { pr: 104, head: sha(104), base: 'main', headRef: 'fleet/104', author: 'agent', title: 'PR 104 stalled job', draft: true, labels: [], idleHours: 100, green: false, triageCls: 'wait', cell: null, queued: false, ridingTrain: false, stackParent: false },
        { pr: 102, head: sha(102), base: 'main', headRef: 'fleet/102', author: 'agent', title: 'PR 102 green', draft: true, labels: [], idleHours: 1, green: true, triageCls: 'wait', cell: null, queued: false, ridingTrain: false, stackParent: false },
        { pr: 103, head: sha(103), base: 'main', headRef: 'fleet/103', author: 'agent', title: 'PR 103 pregate', draft: true, labels: [], idleHours: 1, green: false, triageCls: 'wait', cell: null, queued: false, ridingTrain: false, stackParent: false },
      ];
      const shardInputs: TriagePr[] = [
        { pr: 104, head: sha(104), base: 'main', draft: true, title: 'PR 104 stalled job', labels: [], held: false, headAt: { at: NOW - 100 * H, source: 'commit' }, green: null, olderReceipt: false, redSteps: [], landRefusals: [], cell: null },
        { pr: 102, head: sha(102), base: 'main', draft: true, title: 'PR 102 green', labels: [], held: false, headAt: { at: NOW - H, source: 'commit' }, green: 'LIGHT_PASS_NOT_FULL_GATE', olderReceipt: false, redSteps: [], landRefusals: [], cell: null },
        { pr: 103, head: sha(103), base: 'main', draft: true, title: 'PR 103 pregate', labels: [], held: false, headAt: { at: NOW - H, source: 'commit' }, green: null, olderReceipt: false, redSteps: [], landRefusals: [], cell: null },
      ];
      const doors = standingJobs(jobRoot, new Date(NOW), { door: async () => ({ ok: false }) });
      // PR #104 hangs forever unless runTriageShards enforces jobTimeoutMs / expired
      doors.send = () => new Promise(() => {});
      const lineDone: string[] = [];
      const started = Date.now();
      const shardOut = await runTriageShards({
        inputs: shardInputs,
        fleet,
        facts: new Map(),
        policy: pol,
        fleetPolicy: fleetPol,
        now: new Date(NOW),
        home: jobRoot,
        doors,
        jobTimeoutMs: 120,
        cleanup: new Map([[104, { action: 'rebase', why: 'repair' }]]),
        effects: {
          ready(n) { lineDone.push(`ready:${n}`); return { ok: true }; },
          close: () => ({ ok: false }),
          launchPregate(n) { lineDone.push(`pregate:${n}`); return { ok: true, pid: 12345 }; },
          alive: () => false,
          incidents: () => null,
        },
        jobs: {},
        expired: () => false,
      });
      const elapsed = Date.now() - started;
      const jobLog = readFileSync(join(jobRoot, 'pr-triage.jsonl'), 'utf8');
      ctx.recorder.event('triage.job-timeout', { elapsed, lineDone, ledger: shardOut.ledger });
      if (elapsed > 3000) return simWorldFailure(`stalled job did not time out promptly: ${elapsed}ms`);
      const row104 = shardOut.ledger.find(r => r.pr === 104);
      if (row104?.state !== 'failed' || !jobLog.includes('timed out')) {
        return simWorldFailure(`stalled job #104 did not record timeout failure: ${JSON.stringify(row104)}`);
      }
      if (!lineDone.includes('ready:102') || !lineDone.includes('pregate:103')) {
        return simWorldFailure(`unaffected release line stopped after stalled job: ${lineDone.join(',')}`);
      }

      // 5. Expired run defers recovery without launching it, and zero jobTimeoutMs fails fast instead of hanging.
      let recoverCalls = 0;
      const expiredOut = await runTriageShards({
        inputs: [shardInputs[0]!],
        fleet: [fleet[0]!],
        facts: new Map(),
        policy: pol,
        fleetPolicy: fleetPol,
        now: new Date(NOW),
        home: jobRoot,
        doors,
        jobTimeoutMs: 120,
        cleanup: new Map([[104, { action: 'recover', why: 'recover' }]]),
        recover: async () => { recoverCalls++; return { fresh: true }; },
        effects: {
          ready: () => ({ ok: false }),
          close: () => ({ ok: false }),
          launchPregate: () => ({ ok: false }),
          alive: () => false,
          incidents: () => null,
        },
        jobs: {},
        expired: () => true,
      });
      const deferred104 = expiredOut.ledger.find(r => r.pr === 104);
      if (recoverCalls !== 0 || deferred104?.state !== 'deferred') {
        return simWorldFailure(`expired recovery was not deferred cleanly: calls=${recoverCalls} row=${JSON.stringify(deferred104)}`);
      }

      const zeroStart = Date.now();
      const zeroOut = await runTriageShards({
        inputs: [shardInputs[0]!],
        fleet: [fleet[0]!],
        facts: new Map(),
        policy: pol,
        fleetPolicy: fleetPol,
        now: new Date(NOW),
        home: jobRoot,
        doors,
        jobTimeoutMs: 0,
        cleanup: new Map([[104, { action: 'rebase', why: 'repair' }]]),
        effects: {
          ready: () => ({ ok: false }),
          close: () => ({ ok: false }),
          launchPregate: () => ({ ok: false }),
          alive: () => false,
          incidents: () => null,
        },
        jobs: {},
        expired: () => Date.now() - zeroStart > 500,
      });
      const zero104 = zeroOut.ledger.find(r => r.pr === 104);
      if (zero104?.state !== 'failed' || !zero104.why.includes('limit 0ms')) {
        return simWorldFailure(`zero jobTimeoutMs did not fail fast with limit 0ms: ${JSON.stringify(zero104)}`);
      }

      // Main keeps this scene too: one bounded repair must not delay independent ready work,
      // and 413 open PRs with 1,187 waiting heads still advance while that repair fails.
      const now = new Date('2026-12-25T07:00:00Z');
      const volumeFleet: FleetPr[] = [1, 2].map(pr => ({ pr, head: String(pr).padEnd(40, 'a'), base: 'main', headRef: `fleet/${pr}`,
        author: 'agent', title: `PR ${pr}`, draft: true, labels: [], idleHours: 100, green: pr === 2, triageCls: 'wait',
        cell: null, queued: false, ridingTrain: false, stackParent: false }));
      const inputs: TriagePr[] = volumeFleet.map(f => ({ ...f, green: f.green ? 'pass' : null, held: false, headAt: null,
        cell: null, redSteps: [], olderReceipt: false, landRefusals: [] }));
      let finished = false;
      let readyBeforeTimeout = false;
      const ports = await liveJobPorts(async () => {
        const result = await spawnLand('sh', ['-c', 'sleep 10'], { cwd: ctx.universeRoot, env: process.env, timeoutMs: 250 });
        finished = true;
        return result;
      });
      const home = join(ctx.universeRoot, 'triage');
      const volumeDoors = standingJobs(home, now, { ...ports, repairHosts: () => [] });
      const volumeStarted = Date.now();
      const result = await runTriageShards({ inputs, fleet: volumeFleet, facts: new Map(), policy: livePrTriagePolicy()!,
        fleetPolicy: parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8')), now, home, doors: volumeDoors,
        cleanup: new Map([[1, { action: 'rebase', why: 'repair' }]]),
        effects: { ready: () => { readyBeforeTimeout = !finished; return { ok: true }; }, close: () => ({ ok: false }),
          launchPregate: () => ({ ok: false }), alive: () => false, incidents: () => null }, jobs: {}, expired: () => false });
      const volumeElapsed = Date.now() - volumeStarted;
      ctx.recorder.event('triage.partial-replay', { recordedRuns: 26, unread: 413, waiting: 1187, readyBeforeTimeout, elapsed: volumeElapsed, ledger: result.ledger });
      if (!readyBeforeTimeout) return simWorldFailure('independent ready work waited for stalled repair');
      if (result.ledger[0]?.state !== 'failed' || !result.ledger[0]?.why.includes('timed out')) return simWorldFailure('timeout failure missing');
      if (result.ledger[1]?.state !== 'queued') return simWorldFailure('independent PR not queued');
      if (volumeElapsed > 5000) return simWorldFailure('repair did not terminate within limit');

      // Synthetic reconstruction of the reported volumes: 413 open PR slots, one
      // stalled, and 1,187 successive head revisions waiting across the other slots.
      // Each head is admitted only after its predecessor was queued; the actual
      // historical identities and ordering are not available in the incident text.
      const backlog = new Map<number, string[]>();
      for (let pr = 2; pr <= 413; pr++) backlog.set(pr, []);
      for (let i = 0; i < 1187; i++) {
        const pr = 2 + i % 412;
        backlog.get(pr)!.push((i + 100).toString(16).padStart(40, '0'));
      }
      const queued = new Set<string>();
      let stalledRunning = false;
      let bounded = 0;
      const largeHome = join(ctx.universeRoot, 'large-replay');
      const largePorts = await liveJobPorts(async () => {
        stalledRunning = true;
        const child = await spawnLand('sh', ['-c', 'sleep 10'], { cwd: ctx.universeRoot, env: process.env, timeoutMs: 100 });
        stalledRunning = false;
        bounded++;
        return child;
      });
      const largeDoors = standingJobs(largeHome, now, { ...largePorts, repairHosts: () => [] });
      let beforeTimeout = 0;
      for (let wake = 0; wake < 40; wake++) {
        const current: FleetPr[] = Array.from({ length: 413 }, (_, i) => {
          const pr = i + 1;
          const head = pr === 1 ? 'a'.repeat(40) : backlog.get(pr)![0] ?? 'b'.repeat(40);
          return { pr, head, base: 'main', headRef: `fleet/${pr}`, author: 'agent', title: `PR ${pr}`, draft: true,
            labels: [], idleHours: 100, green: pr !== 1, triageCls: 'wait', cell: null, queued: false,
            ridingTrain: false, stackParent: false, personOnly: pr !== 1 && backlog.get(pr)!.length === 0 };
        });
        const rows: TriagePr[] = current.map(f => ({ ...f, green: f.green ? 'pass' : null, held: false, headAt: null,
          cell: null, redSteps: [], olderReceipt: false, landRefusals: [] }));
        const out = await runTriageShards({ inputs: rows, fleet: current, facts: new Map(), policy: livePrTriagePolicy()!,
          fleetPolicy: parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8')), now, home: largeHome, doors: largeDoors,
          cleanup: new Map([[1, { action: 'rebase', why: 'repair' }]]),
          effects: { ready: pr => {
            if (stalledRunning) beforeTimeout++;
            const head = backlog.get(pr)!.shift()!;
            if (queued.has(head)) throw new Error('duplicate head');
            queued.add(head);
            return { ok: true };
          }, close: () => ({ ok: false }), launchPregate: () => ({ ok: false }), alive: () => false, incidents: () => null },
          jobs: {}, expired: () => false });
        if (out.ledger.length !== 413) return simWorldFailure(`wake ${wake}: unread PRs not classified`);
        if (out.ledger[0]?.state !== 'failed' || !out.ledger[0]?.why.includes('timed out'))
          return simWorldFailure(`wake ${wake}: stalled repair lost its failure`);
        const expectedQueued = wake < 38 ? 30 : wake === 38 ? 25 : 22;
        if (out.ledger.filter(row => row.state === 'queued').length !== expectedQueued)
          return simWorldFailure(`wake ${wake}: unrelated queue did not advance: ${out.ledger.filter(row => row.state === 'queued').length}, total ${queued.size}`);
        if (wake === 25 && (queued.size !== 780 || [...backlog.values()].reduce((n, heads) => n + heads.length, 0) !== 407))
          return simWorldFailure('26 wake-ups did not reduce the recorded backlog');
      }
      const remaining = [...backlog.values()].reduce((n, heads) => n + heads.length, 0);
      ctx.recorder.event('triage.volume-replay', { wakes: 40, incidentWakes: 26, open: 413, initialWaiting: 1187, queued: queued.size,
        remaining, beforeTimeout, bounded });
      if (queued.size !== 1187 || remaining !== 0 || beforeTimeout !== 1187 || bounded !== 40)
        return simWorldFailure(`volume replay mismatch: queued ${queued.size}, waiting ${remaining}, before timeout ${beforeTimeout}, stopped ${bounded}`);
      const lines = readFileSync(join(largeHome, 'pr-triage.jsonl'), 'utf8').trim().split('\n');
      if (lines.length !== 16520) return simWorldFailure(`volume replay lost ledger rows: ${lines.length}`);

      ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5, hints: 0, calls: 0, costUsd: 0, timeMs: elapsed });
      return { ok: true };
    },
  },
];
