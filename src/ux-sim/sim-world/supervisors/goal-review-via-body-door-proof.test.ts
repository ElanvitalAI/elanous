// GOAL-REVIEW-VIA-BODY-DOOR-PROOF · POSIX fleet only (Windows does not run the SSH gate supervisor).
import { writeHostFacts } from '../../../guardian-agent/hosts.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { recordSlotCapacityPolicy, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { afterAll, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { parse } from 'yaml';
import { agentHome } from '../../../loop-agent/memory.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import type { BodyCtx, Observation } from '../../../loop-agent/runtime.js';
import { emptyReviewLoopState, readReviewLoopState, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import { fileReviewLedgerStore } from '../../../kit/stage-ledger/review.js';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { dispatchReview, publishReview, reviewJobCommands } from '../../../agent-substrate/review-body.js';
import { EX_TEMPFAIL, loadReviewPlacementPolicy, type PlacementRunDeps } from '../../../agent-substrate/review-placement.js';
import { pinFixedReviewColumn } from '../../../kit/review-mix/fixed-column.fixture.js';
import { decideReviewer, loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { createReviewLoopBody, liveReviewLoopDeps, readReviewResultView } from '../../../loop-agent/v3/review-loop-kind.js';

afterAll(pinFixedReviewColumn());
const pr = 51842;
const head = 'b'.repeat(40);
const timing = { pollIntervalSeconds: 0.05, termGraceSeconds: 0.05, readyIntervalSeconds: 0.01, cleanupMarginSeconds: 0.05 };
const fixture = () => mkdtempSync(join(tmpdir(), 'review-body-'));
const watchdog = parse(readFileSync(join(import.meta.dir, '../../../self-implement/gate-remote-supervise.policy.yaml'), 'utf8')).test.watchdog_ms;
const shell = (cmd: string) => spawnSync('sh', ['-c', cmd], { timeout: watchdog });

for (const mode of ['remote', 'relay', 'death', 'timeout', 'exhausted', 'local',
  'body-deadline-two-attempts', 'body-deadline-then-ssh', 'body-ssh-then-deadline', 'body-cap-unknown', 'body-outbox-pull-failure', 'body-outbox-empty', 'body-outbox-merge-failure']) {
  test('review-loop start → ' + mode, async () => {
    const root = fixture();
    const prior = process.env.RESOURCE_FACTS_LEDGER;
    const ledgerPath = process.env.RESOURCE_FACTS_LEDGER = resourceLedgerPath(root);
    try {
      const dir = join(root, 'review-results');
      const entry = join(root, 'fake-cli');
      const seen: string[] = [];
      const failures: string[] = [];
      const reasons: string[] = [];
      const stalled = mode.includes('deadline');
      const unreachable = mode === 'body-deadline-then-ssh' ? 'body-b' : mode === 'body-ssh-then-deadline' ? 'body-a' : null;
      const unknown = mode === 'body-cap-unknown';
      const retained = mode.startsWith('body-outbox-');
      let firstTick: number | undefined;
      let tick = 0;
      const waitEnds: number[] = [];
      const exits: (number | null)[] = [];
      const hosts = mode === 'local' || unknown ? [] : ['body-a', 'body-b', 'body-c'];
      for (const host of hosts) writeHost({ op: 'add', host, by: 'GUARDIAN', health: 'ready',
        reason: 'Synthetic review body', addTags: ['role:review'] }, { ledgerPath });
      for (const host of hosts) recordSlotCapacityPolicy({ kind: 'host', host, capacity: 3 }, new Date(), ledgerPath); // 출처: #41533 — synthetic host capacity row
      writeHostFacts(hosts.map((host, load1) => ({ host, reachable: true, load1, ncpu: 16, memAvailGb: 256, diskFreeMb: 60000 })), new Date(), ledgerPath);
      const policy = { ...loadReviewPlacementPolicy(), remoteCwd: root, remoteEntry: entry, remoteConfigDir: root + '/remote',
        sshConnectTimeoutSec: 2, loopBodyLimitSec: stalled ? 10 : watchdog / 1000 };
      const row = { pr, headCommit: head, currentHeadCommit: head, reviewed: true, verdict: 'fail', mustFix: ['synthetic finding'] };
      const name = `pr-${pr}-${head.slice(0, 12)}.json`;
      let publication: Buffer | undefined;
      writeFileSync(entry, `#!/bin/sh
echo ledger >"$ELANOUS_REVIEW_OUTBOX/marker"
${stalled ? 'echo $$ >"$ELANOUS_REVIEW_HOST.pid"; while :; do sleep 1; done' : ':'}
if test "$ELANOUS_REVIEW_HOST" = body-a; then
  ${mode === 'death' ? 'kill -KILL $$' : mode === 'timeout' ? 'while :; do :; done' : ':'}
fi
test "$ELANOUS_REVIEW_PLACED" = 1 && test -n "$ELANOUS_REVIEW_BRAIN" || exit 125
exec "${process.execPath}" "${root}/save.ts"
`, { mode: 0o700 });
      writeFileSync(join(root, 'save.ts'), `
        import { persistReviewedResult } from '${join(import.meta.dir, '../../../agent-substrate/self-review-cli.ts')}';
        const row = ${JSON.stringify(row)};
        const base = process.env.ELANOUS_REVIEW_JOB ? '${root}/remote' : '${root}';
        await persistReviewedResult({ enriched: row, pinnedHead: row.headCommit, pr: row.pr, lessonSignal: false,
          canonicalResultPath: base + '/review-results/${name}', normalized: { result: row, count: 0 } });
        console.log(JSON.stringify(row));
      `);
      const ports: PlacementRunDeps & { localHost: string } = {
        localHost: 'origin', hosts: () => ({ localCap: unknown ? null : mode === 'relay' ? 0 : 1, hosts: hosts.map((host, load1) => ({ host, load1, cap: 1, ncpu: 4, preemptible: mode === 'relay' })) }),
        isHq: () => true, claimLocalAcp: () => () => {},
        relayFor: () => () => ({ backend: 'fixture', url: 'http://localhost' }),
        // SPOT-REVIEW-BODY-CAPS: cached logins must not override a preemptible body's relay.
        brainChoices: () => host => ({ ok: true, role: 'review', host, id: host, account: host, provider: '', model: '',
          billing: 'subscription', why: 'fixture', skipped: [], failoverLeft: 0 }),
        out: stdout => writeFileSync(join(root, 'log'), stdout),
        log(event, data) { if (event === 'body-infra') { failures.push(String(data.host)); reasons.push(String(data.why)); } },
        ssh(host, cmd, opts) {
          if (retained && cmd.includes('tar -cf -')) {
            if (mode === 'body-outbox-pull-failure') return { rc: 255, stdout: Buffer.from('partial') };
            if (mode === 'body-outbox-empty') return { rc: 0, stdout: Buffer.alloc(0) };
          }
          if (cmd.includes('setsid')) {
            expect(cmd).not.toContain('fixture-secret');
            if (mode === 'relay') expect(cmd).toContain('"relay":');
            seen.push(host);
            waitEnds.push(tick + opts.timeoutMs!);
            if (mode === 'exhausted' || host === unreachable) return { rc: 255 };
          }
          const r = spawnSync('sh', ['-c', cmd], { timeout: opts.timeoutMs ?? watchdog });
          if (cmd.includes('setsid')) exits.push(r.status);
          if (cmd.startsWith('cat ')) publication = r.stdout;
          return { rc: r.status, stdout: r.stdout };
        },
        callId: () => crypto.randomUUID(), now() {
          tick = Date.now();
          firstTick ??= tick;
          return tick;
        }, sleep: async () => false, localFiles: () => null, takeFiles: () => {},
        seedOutbox: () => null, overCapAllow: () => [], mergeOutbox: async () => {
          if (mode === 'body-outbox-merge-failure') throw new Error('ledger busy');
          return { appended: {}, jud: [] };
        },
      };
      let done: Promise<number> | undefined;
      const deps = liveReviewLoopDeps({ stateRoot: root, card: loadCard('review-loop') }, {
        slotRoot: join(root, 'slots'), reviewCap: () => 1, resolveRepo: () => ({ root: null, slug: null }),
        spawnReview(args, opts) {
          expect(opts.detached).toBe(true);
          expect(opts.bin).toEndWith('/review-wait.ts');
          done = dispatchReview([...args], { ...opts.env, GH_TOKEN: 'fixture-secret' }, root, ports, async (_, env) => {
            seen.push(env.ELANOUS_REVIEW_HOST!);
            return spawnSync(process.execPath, [join(root, 'save.ts')], { env }).status ?? EX_TEMPFAIL;
          }, policy, timing);
          return { pid: process.pid, unref() {} };
        },
      });
      const reviewer = decideReviewer({ pr, policy: loadReviewMixPolicy(), signals: null }).primary;
      const log = join(root, 'log');
      const start = deps.start(pr, head, reviewer, log, mode === 'remote' ? { fleetHost: hosts[1] } : {});
      if (!start.ok) throw new Error(start.why);
      const code = await done;
      const refused = mode === 'local' || mode === 'exhausted' || unknown || stalled;
      if (retained) {
        expect(readReviewResultView(dir, pr, head)?.verdict).toBe('fail');
        expect(code).toBe(EX_TEMPFAIL);
        expect(seen).toEqual(['body-a']);
        const base = join(policy.remoteConfigDir, 'review-outbox');
        const boxes = readdirSync(base);
        expect(boxes).toHaveLength(1);
        expect(readFileSync(join(base, boxes[0]!, 'marker'), 'utf8').trim()).toBe('ledger');
        expect(JSON.parse(readFileSync(log, 'utf8')).reviewed).toBe(false);
        return;
      }
      expect(code).toBe(refused ? EX_TEMPFAIL : 0);
      if (stalled) {
        expect(exits).toEqual(unreachable ? [124] : [124, 124]);
        const { failureReason } = JSON.parse(readFileSync(log, 'utf8'));
        expect(reasons.filter(reason => reason === 'time limit')).toHaveLength(unreachable ? 1 : 2);
        if (!unreachable) expect(failureReason).toBe('time limit');
        else expect(failureReason).toContain('time limit');
        expect(failureReason.includes('ssh')).toBe(unreachable !== null);
        for (const host of ['body-a', 'body-b'].filter(h => h !== unreachable)) {
          const pid = Number(readFileSync(join(root, host + '.pid'), 'utf8'));
          expect(() => process.kill(pid, 0)).toThrow();
        }
        expect(Math.max(...waitEnds)).toBeLessThanOrEqual(firstTick! + policy.loopBodyLimitSec * 1000);
      }
      expect(seen).toEqual(unknown || mode === 'local' ? [] : mode === 'remote' ? ['body-b'] : mode === 'relay' ? ['body-a'] : ['body-a', 'body-b']);
      expect(failures).toEqual(refused ? seen : seen.slice(0, -1));
      if (refused) {
        expect(readReviewResultView(dir, pr, head)).toBeNull();
        const card = loadCard('review-loop');
        const home = agentHome(root, card.id);
        const state = emptyReviewLoopState();
        state.runs.push({ pr, head, reviewer, log, token: start.token, pid: start.pid, startedAt: new Date().toISOString(), attempt: 1 });
        expect(writeReviewLoopState(home, state)).toBe(true);
        const body = createReviewLoopBody({ stateRoot: root, card }, {
          ...deps, alive: () => false, landRows: () => [], result: () => null, post: () => null,
          p0GreenWaits: () => [], proactiveGreenWaits: () => [], trainRequests: () => [],
        });
        await withPolicies(card.policies, async () => {
          const ctx = { now: new Date(), card } as BodyCtx;
          const obs = await body.observe(ctx) as Observation;
          const settle = body.plan(obs, ctx).find(p => p.action === 'settle')!;
          await body.actions.settle!.run(settle.target!, { ...ctx, obs, by: 'test' });
        });
        const settled = readReviewLoopState(home);
        expect(settled.runs).toHaveLength(0);
        // A review that used up its time did run, whichever host failed otherwise. An unreachable host ran nothing.
        expect(Object.values(settled.headRuns ?? {}).map(r => r.n)).toEqual(stalled ? [1] : []);
        // A time limit is this reviewer's failure on this PR (two in a row move the PR on). An unreachable host is a refusal.
        const row = fileReviewLedgerStore(root).read().rows.at(-1)?.meta;
        expect([row?.failed, row?.refused]).toEqual(stalled ? [true, undefined] : [false, 'review-placement-unavailable']);
        expect(deps.freeSlots()).toBe(1);
      } else {
        expect(readReviewResultView(dir, pr, head)).toMatchObject({ verdict: 'fail', mustFix: row.mustFix });
        expect(JSON.parse(readFileSync(join(dir, name), 'utf8')).reviewHost).toBe(seen.at(-1));
        if (mode !== 'local') publishReview(root, seen.at(-1)!, pr, head, publication!);
        expect(readdirSync(dir)).toEqual([name]);
      }
    } finally {
      if (prior === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = prior;
      rmSync(root, { recursive: true, force: true });
    }
  }, 30000);
}

test('the shipped limit leaves a 317 s review room on either attempt, and ends before the loop gives the run up', () => {
  const policy = loadReviewPlacementPolicy();
  const limit = policy.loopBodyLimitSec!;
  const transfer = policy.sshConnectTimeoutSec;
  const first = Math.floor((limit - transfer) / 2);
  const second = Math.floor(limit - first - 2 * transfer);
  expect(first).toBeGreaterThan(317);
  expect(second).toBeGreaterThan(317);
  expect(limit).toBeLessThan(15 * 60);
  expect(limit).toBeLessThan(Number(loadCard('review-loop').policies!.no_result_min) * 60);
});

test('SSH waiter exits, detached grandchild completes by job id with descriptors redirected', () => {
  const root = fixture();
  try {
    const job = join(root, 'call');
    const commands = reviewJobCommands(job, 'sleep 1; echo complete', 6, timing);
    const r = shell(commands.start.replace('while ! test', 'exit 255; while ! test'));
    expect(r.status).toBe(255);
    expect(r.stdout.length).toBe(0);
    expect(existsSync(join(job, 'status'))).toBe(false); // inherited SSH pipes would have held spawnSync open
    expect(shell(commands.resume).stdout.toString().trim()).toBe('complete');
    expect(readFileSync(join(job, 'worker-rc'), 'utf8')).toBe('0');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 15000);
