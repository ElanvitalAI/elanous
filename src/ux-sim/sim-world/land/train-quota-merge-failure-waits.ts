// TRAIN-QUOTA-MERGE-FAILURE-WAITS — GitHub quota error on first merge waits and resumes, or sends back on limit expiry
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { HqDeps } from '../../../hq/hq.js';
import { fileLeaseStore } from '../../../hq/lease.js';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { OpsValueStore } from '../../../kit/ops-values/store.js';
import type { LandDeps } from '../../../land-graph/land-graph.js';
import { runLandTrain } from '../../../land-graph/train/body.js';
import { livePorts, loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { directLandMergeExit, executeDirectLandGitFirst } from '../../../land-guard/direct-land-git.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const q = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

function setupRepoAndTrain(root: string, prIds: readonly number[], opts: {
  quotaFailuresOnFirst: number;
  readPauseMaxMin: number;
  readRetrySec: number;
  retryAfterSec: number;
}) {
  mkdirSync(root, { recursive: true });
  const repo = join(root, 'repo'), stateRoot = join(root, 'state'), tools = join(root, 'tools');
  mkdirSync(repo, { recursive: true });
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(tools, { recursive: true });

  const git = (...args: string[]) => {
    const r = Bun.spawnSync(['git', '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo });
    if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr.toString()}`);
    return r.stdout.toString().trim();
  };

  git('init', '-qb', 'main');
  writeFileSync(join(repo, 'base.txt'), 'base\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  const main = git('rev-parse', 'HEAD');

  const cars: Car[] = [];
  for (const pr of prIds) {
    git('checkout', '-qB', `change-${pr}`, main);
    const file = `plain-${pr}.txt`;
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), `export const pr${pr} = ${pr};\n`);
    git('add', file);
    git('commit', '-qm', `change ${pr}`);
    const head = git('rev-parse', 'HEAD');
    git('update-ref', `refs/pull/${pr}/head`, head);
    cars.push({ pr, head, files: [file], changedLines: 1, priorRefusals: 0, receipt: `desk-${pr}` });
  }
  git('checkout', '-qB', 'worker', main);
  git('remote', 'add', 'origin', repo);
  git('update-ref', 'refs/remotes/origin/main', main);

  const set = (key: string, value: number | string) => {
    const store = OpsValueStore.open(stateRoot)!;
    try { store.set(`land-train.yaml#${key}`, value, 'OP', 'sim', null, new Date().toISOString()); }
    finally { store.close(); }
  };
  for (const [key, value] of [['system_share_pct', 100], ['system_lands.named', 'other'], ['system_lands.left', 100]] as const) {
    set(key, value);
  }

  const ledgerFile = join(root, 'train.jsonl');
  writeFileSync(ledgerFile, JSON.stringify({ event: 'train.landed', at: new Date(Date.now() - 3_600_000).toISOString() }) + '\n');

  const desk = liveDeskStore(stateRoot);
  const nowIso = new Date().toISOString();
  for (const c of cars) {
    const key = `cheap-check-${c.pr}`, receiptPath = join(root, `${key}.json`);
    writeFileSync(receiptPath, JSON.stringify({ key, attempt: 1, head: c.head, main, rc: 0, verdict: 'GREEN', failures: [] }));
    desk.write({ key, kind: 'cheap-check', status: 'done', params: { pr: String(c.pr), head: c.head, main }, attempt: 1, queuedAt: nowIso, updatedAt: nowIso, endedAt: nowIso, result: { rc: 0, receiptPath } } as never);
  }

  const attemptsFile = join(root, 'attempts.txt');
  const receiptNamesFile = join(root, 'receipt-names.txt');
  const script = join(root, 'land-direct.sh');
  writeFileSync(script, `#!/bin/sh
pr="$2"; head="$4"; receipt="$LAND_BATCH_RECEIPT"
echo "$receipt" >> ${q(receiptNamesFile)}
count=0
if [ -f ${q(attemptsFile)} ]; then
  count=$(grep -c "^$pr$" ${q(attemptsFile)} || true)
fi
echo "$pr" >> ${q(attemptsFile)}
if [ "$pr" = "${prIds[0]}" ] && [ "$count" -lt "${opts.quotaFailuresOnFirst}" ]; then
  echo "gh-quota-wait: gh 한도 (primary rate limit): API rate limit already exceeded (retry-after=${opts.retryAfterSec}s)" >&2
  echo "HOLD merge rc=75 (gh 한도 · reguard 한도 — 거절 아님 · 줄에 다시)"
  exit 75
fi
cd ${q(repo)} || exit 1
main=$(git rev-parse refs/heads/main) || exit 1
tree=$(git merge-tree --write-tree "$main" "$head") || exit 1
commit=$(echo "change $pr (#$pr)" | git -c user.name=Sim -c user.email=sim@example.invalid commit-tree "$tree" -p "$main") || exit 1
git update-ref refs/heads/main "$commit" "$main" || exit 1
git update-ref refs/remotes/origin/main "$commit" "$main" || exit 1
echo "merged $pr"
`, { mode: 0o755 });

  let fakeNow = 1_700_000_000_000;
  const waitCalls: number[] = [];
  const shipped = parseLandTrainPolicy(loadLandTrainPolicyFile());
  const policy = {
    ...shipped,
    intake: { ...shipped.intake, idleSec: 0.01 },
    verify: { readRetries: 3, readRetrySec: opts.readRetrySec, readPauseMaxMin: opts.readPauseMaxMin },
  };
  const deps = {
    stateRoot,
    reviewHold: () => ({ admit: true, via: 'clear' }),
  } as unknown as LandDeps;

  const live = livePorts(
    policy,
    {
      stateRoot,
      seatState: root,
      tools,
      repo,
      ledgerFile,
      landLock: join(root, 'land.lock'),
      predictorFile: join(root, 'predictor.json'),
      knowhowFile: join(root, 'knowhow.md'),
      landDirect: ['sh', script],
    },
    () => {},
    deps,
    {
      spacingMs: 0,
      now: () => fakeNow,
      cooldownUntil: () => 0,
      wait: async (ms: number) => {
        waitCalls.push(ms);
        fakeNow += ms;
      },
    },
  );

  const ledgerRows: Record<string, unknown>[] = [];
  const ports = {
    ...live,
    fast: { cut: () => live.fast!.cut(), post: async () => {}, check: async () => ({ verdict: 'green' as const, detail: 'synthetic GREEN' }) },
    build: async (_tip: string, own: Car[]) => ({ commit: own[0]!.head, merged: own, conflicts: [] }),
    check: async () => ({ verdict: 'green' as const, detail: 'synthetic GREEN' }),
    verifyReceipt: async (c: Car) => ({ head: c.head, receipt: c.receipt, reviewRequired: false }),
    deskTicket: (pr: number) => `desk-${pr}`,
    now: () => fakeNow,
    wait: async (ms: number) => { fakeNow += ms; },
    ledger: (row: Record<string, unknown>) => {
      ledgerRows.push(row);
      live.ledger(row);
    },
  };

  return {
    repo,
    stateRoot,
    cars,
    policy,
    ports,
    waitCalls,
    ledgerRows,
    receiptNames: () => existsSync(receiptNamesFile) ? readFileSync(receiptNamesFile, 'utf8').trim().split('\n') : [],
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TRAIN-QUOTA-MERGE-FAILURE-WAITS',
    title: 'GitHub quota error on first merge waits and resumes, or sends back on limit expiry',
    async run(ctx) {
      // 1. Verify direct-land-git classifies GitHub quota failure with retry-after as gh-quota-wait (rc 75)
      const directRoot = join(ctx.universeRoot, 'direct');
      const directRepo = join(directRoot, 'repo');
      const directState = join(directRoot, 'state');
      mkdirSync(directRepo, { recursive: true });
      mkdirSync(directState, { recursive: true });
      const git = (...args: string[]) => {
        const r = Bun.spawnSync(['git', '-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: directRepo });
        if (r.exitCode !== 0) throw new Error(r.stderr.toString());
        return r.stdout.toString().trim();
      };
      git('init', '-qb', 'main');
      writeFileSync(join(directRepo, 'f.txt'), '0\n');
      git('add', '.');
      git('commit', '-qm', 'init');
      const baseMain = git('rev-parse', 'HEAD');
      git('checkout', '-qb', 'pr-1', baseMain);
      writeFileSync(join(directRepo, 'f.txt'), '1\n');
      git('add', '.');
      git('commit', '-qm', 'pr1');
      const prHead = git('rev-parse', 'HEAD');
      git('checkout', '-q', 'main');
      git('remote', 'add', 'origin', directRepo);
      git('update-ref', 'refs/remotes/origin/main', baseMain);
      git('update-ref', 'refs/pull/1/head', prHead);

      const leasePath = join(directRoot, 'lease.json');
      writeFileSync(leasePath, JSON.stringify({ holder: 'hq-sim', generation: 1, acquiredAt: 100, renewedAt: 100, ttlSeconds: 1500 }));
      const hqDeps: HqDeps = {
        config: { hostName: 'hq-sim', standby: '' },
        hostPath: join(directRoot, 'host'),
        localPath: join(directRoot, 'local.json'),
        store: fileLeaseStore(leasePath, () => 200),
        now: () => 200,
        log: () => {},
      };
      const directRes = executeDirectLandGitFirst({
        repo: directRepo,
        stateRoot: directState,
        pr: 1,
        expectedHead: prHead,
        fromTrain: true,
        snapshotRow: { number: 1, headRefOid: prHead, baseRefName: 'main', isDraft: false, files: [{ path: 'f.txt' }] },
        hqDeps,
        gh: () => ({
          ok: false,
          status: 1,
          stdout: '',
          stderr: 'GraphQL: API rate limit already exceeded for user ID 1\nretry-after: 5',
        }),
      });
      if (directRes.ok || directRes.outcome !== 'gh-quota-wait' || directLandMergeExit(directRes) !== 75 || !directRes.reason.includes('retry-after=5s')) {
        return simWorldFailure(`direct-land-git quota classification failed: ${JSON.stringify(directRes)}`);
      }
      ctx.recorder.event('direct-land-git.quota', { outcome: directRes.outcome, exit: directLandMergeExit(directRes), reason: directRes.reason });

      // 2. C1 + U1: First of four checked cars hits quota error -> train waits, resumes, lands all 4, sends back none
      const resumeCase = setupRepoAndTrain(join(ctx.universeRoot, 'resume'), [101, 102, 103, 104], {
        quotaFailuresOnFirst: 1,
        readPauseMaxMin: 1,
        readRetrySec: 10,
        retryAfterSec: 5,
      });
      const resumeOut = await runLandTrain(resumeCase.cars, resumeCase.ports, resumeCase.policy, { root: join(ctx.universeRoot, 'resume', 'run') });
      const landedPrs = resumeOut.landed.map(x => x.pr);
      const sentBackPrs = resumeOut.sentBack.map(x => x.pr);
      const waitEvents = resumeCase.ledgerRows.filter(r => r.event === 'train.merge-quota-wait');
      const receipts = resumeCase.receiptNames();
      ctx.recorder.event('train.quota-resume', { landedPrs, sentBackPrs, waitCalls: resumeCase.waitCalls, waitEvents: waitEvents.length, receipts });

      if (JSON.stringify(landedPrs) !== JSON.stringify([101, 102, 103, 104])) {
        return simWorldFailure(`expected all 4 cars [101,102,103,104] to land after quota wait, got ${JSON.stringify(landedPrs)} (sentBack=${JSON.stringify(resumeOut.sentBack)})`);
      }
      if (sentBackPrs.length !== 0) {
        return simWorldFailure(`expected 0 checked cars sent back on quota wait, got ${JSON.stringify(resumeOut.sentBack)}`);
      }
      if (resumeCase.waitCalls.length !== 1 || resumeCase.waitCalls[0] !== 5000 || waitEvents.length !== 1) {
        return simWorldFailure(`expected 1 quota wait of 5000ms and 1 ledger event, got waits=${JSON.stringify(resumeCase.waitCalls)} events=${waitEvents.length}`);
      }
      if (new Set(receipts).size < 2) {
        return simWorldFailure(`expected distinct retry batch-receipt path for --launch-key, got ${JSON.stringify(receipts)}`);
      }

      // 3. E1: Quota does not recover within wait limit -> sends car back with clear explanation
      const expiryCase = setupRepoAndTrain(join(ctx.universeRoot, 'expiry'), [201, 202, 203, 204], {
        quotaFailuresOnFirst: 99,
        readPauseMaxMin: 0.25, // 15s limit
        readRetrySec: 10,
        retryAfterSec: 10,
      });
      const expiryOut = await runLandTrain(expiryCase.cars, expiryCase.ports, expiryCase.policy, { root: join(ctx.universeRoot, 'expiry', 'run') });
      const expiryLanded = expiryOut.landed.map(x => x.pr);
      const expiryBack = expiryOut.sentBack.map(x => x.pr);
      const firstBackWhy = expiryOut.sentBack.find(x => x.pr === 201)?.why ?? '';
      const timeoutEvents = expiryCase.ledgerRows.filter(r => r.event === 'train.merge-quota-timeout');
      ctx.recorder.event('train.quota-expiry', { expiryLanded, expiryBack, firstBackWhy, waitCalls: expiryCase.waitCalls, timeoutEvents: timeoutEvents.length });

      if (expiryLanded.length !== 0) {
        return simWorldFailure(`expected 0 cars landed when wait limit expires, got ${JSON.stringify(expiryLanded)}`);
      }
      if (JSON.stringify(expiryBack) !== JSON.stringify([201, 202, 203, 204])) {
        return simWorldFailure(`expected [201,202,203,204] sent back on wait limit expiry, got ${JSON.stringify(expiryBack)}`);
      }
      if (!firstBackWhy.includes('GitHub quota wait limit exceeded')) {
        return simWorldFailure(`expected clear quota wait limit explanation for PR 201, got ${JSON.stringify(firstBackWhy)}`);
      }
      if (timeoutEvents.length !== 1 || expiryCase.waitCalls.reduce((a, b) => a + b, 0) !== 10_000) {
        return simWorldFailure(`expected 1 timeout event and 10000ms total wait within 15000ms limit, got waits=${JSON.stringify(expiryCase.waitCalls)} events=${timeoutEvents.length}`);
      }

      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2 });
      return { ok: true };
    },
  },
];
