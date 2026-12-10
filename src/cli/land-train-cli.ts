// `eln land train` — LAND-TRAIN-BUNDLE v1 (대표 12-04 05:57 «빠르게 묶음 착지로»): run graphs/land/train.yaml over GREEN PRs.
//   eln land train plan <pr…>   the trains the queue would form (cars · p · deferred) — reads only
//   eln land train run <pr…>    build ⊕ ONE combined check ⊕ back-to-back lands (single writer) · red → riskiest-first isolation
// Queue order = the order given (landing order). Ledger = <stateRoot>/land-graph/train.jsonl.
import { closeSync, existsSync, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import type { LandTrainPolicy } from '../land-graph/train/plan.js';
import type { ServeDeps, fileQueueStore } from '../land-graph/train/queue.js';
import type { GreenGitHub, LivePaths } from '../land-graph/train/live.js';
import { resolve } from 'node:path';
import { HOUR_MS } from '../kit/kpi/index.js';
import type { Command } from 'commander';
import { prsOf, registerLandTrainPlanCommand } from './land-train-cli-commands.js';

/** The last `bytes` of the train ledger (a serve restart only needs the holds of the last hours) · absent = ''. */
export function readLedgerTail(file: string, bytes = 4 * 1024 * 1024): string { // not-policy: read size
  if (!existsSync(file)) return '';
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size; const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len); readSync(fd, buf, 0, len, size - len);
    const text = buf.toString('utf8');
    return len < size ? text.slice(text.indexOf('\n') + 1) : text;
  } finally { closeSync(fd); }
}

export function trainIdentityPorts(live: Pick<typeof import('../land-graph/train/live.js'), 'liveReviewSettled' | 'liveSameReceiptIdentity'>, paths: { stateRoot: string; repo: string }) {
  return {
    reviewSettled: live.liveReviewSettled(paths.stateRoot, paths.repo),
    sameIdentity: live.liveSameReceiptIdentity(paths.repo),
  };
}

export async function serveLandTrain(policy: LandTrainPolicy, paths: LivePaths,
  deps: Omit<ServeDeps, 'queue' | 'wait' | 'greenIntake' | 'greenDeparture'> & { queue: ReturnType<typeof fileQueueStore> },
  clock?: { wait(ms: number): Promise<void> },
  github?: GreenGitHub,
  env = process.env,
) {
  const { createGreenIntake, watchGreenReceipts } = await import('../land-graph/train/green-intake.js');
  const { liveGreenSource } = await import('../land-graph/train/live.js');
  const { serveQueue, lastIntakeHolds } = await import('../land-graph/train/queue.js');
  const now = deps.now ?? Date.now;
  const source = liveGreenSource(paths, github, env);
  const cap = policy.intake.greenReadmitCap;
  if (cap === undefined) throw new Error('land-train policy: intake.green_readmit_cap is required for serve');
  const tickMs = policy.intake.idleSec * 1000;
  const intake = createGreenIntake({ ...deps, ...source, ledgerFile: paths.ledgerFile }, {
    cap, tickMs, windowMs: policy.train.receiptMaxAgeMin * 60_000,
    ...(policy.intake.greenOrphanLookbackH === undefined ? {} : { orphanLookbackMs: policy.intake.greenOrphanLookbackH * HOUR_MS }),
    ...(policy.intake.greenOrphanPerSweep === undefined ? {} : { orphanPerSweep: policy.intake.greenOrphanPerSweep }),
  });
  let watcher: ReturnType<typeof watchGreenReceipts> | undefined;
  let dirty = true;
  let lastSweep = -Infinity;
  let wake: (() => void) | undefined;
  return serveQueue({
    ...deps,
    recentHolds: deps.recentHolds ?? (() => lastIntakeHolds(readLedgerTail(paths.ledgerFile))),
    greenDeparture: intake.departure,
    async greenIntake(busy, parked) {
      if (!watcher && existsSync(source.dir)) {
        const watchError = (e: unknown) => {
          watcher?.close();
          watcher = undefined;
          deps.ledger({ event: 'train.green-intake-watch-error', error: String(e) });
        };
        try {
          watcher = watchGreenReceipts(source.dir, () => { dirty = true; wake?.(); }, watchError);
        } catch (e) { watchError(e); }
      }
      const at = now();
      if (!dirty && at - lastSweep < tickMs) return;
      dirty = false;
      lastSweep = at;
      return intake.sweep(busy, parked);
    },
    wait: (ms) => clock ? clock.wait(ms) : new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); if (wake === done) wake = undefined; resolve(); };
      const timer = setTimeout(done, ms);
      wake = done;
    }),
  }, policy).finally(() => watcher?.close());
}

export function registerLandTrainCommand(land: Command, statusIo: {
  paths?: () => LivePaths;
  github?: GreenGitHub;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  print?: (line: string) => void;
} = {}): void {
  const train = land.command('train').description('Land train — GREEN PRs ride one combined check (ratchet ⊕ tsc ⊕ isolation) and land back to back (graphs/land/train.yaml)');
  registerLandTrainPlanCommand(train);
  train.command('status').option('--json').description('Count same-head GREEN PRs outside the queue in the receipt window')
    .action(async (o: { json?: boolean }) => {
      try {
        const live = await import('../land-graph/train/live.js');
        const { greenOutsideQueue } = await import('../land-graph/train/green-intake.js');
        const { fileQueueStore, landTrainQueuePath } = await import('../land-graph/train/queue.js');
        const { parseLandTrainPolicy } = await import('../land-graph/train/plan.js');
        const paths = statusIo.paths?.() ?? live.livePaths();
        const policy = parseLandTrainPolicy(live.loadLandTrainPolicyFile());
        const source = live.liveGreenSource(paths, statusIo.github, statusIo.env);
        const queue = fileQueueStore(landTrainQueuePath(paths.stateRoot, statusIo.env));
        const since = (statusIo.now ?? Date.now)() - policy.train.receiptMaxAgeMin * 60_000;
        const lookbackH = policy.intake.greenOrphanLookbackH;
        const count = await greenOutsideQueue({ ...source, queue }, since,
          lookbackH === undefined ? -Infinity : (statusIo.now ?? Date.now)() - lookbackH * HOUR_MS);
        (statusIo.print ?? console.log)(o.json ? JSON.stringify({ greenOutsideQueue: count }) : `GREEN PRs outside the queue: ${count}`);
      } catch (e) { console.error(`land train status: ${String(e)}`); process.exitCode = 1; }
    });
  train.command('serve').option('--json').description('serve the lane queue file (LAND_TRAIN_QUEUE · `PR|note` lines · its flock) — up to intake.workers trains in flight with disjoint files · sent-back cars go back to the queue head')
    .action(async () => {
      try {
        const { parseLandTrainPolicy } = await import('../land-graph/train/plan.js');
        const { runLandTrain } = await import('../land-graph/train/body.js');
        const { stemRepair, loadStemPolicy } = await import('../kit/elan-stem/index.js');
        const { fileQueueStore, landTrainQueuePath } = await import('../land-graph/train/queue.js');
        const live = await import('../land-graph/train/live.js');
        const policy = parseLandTrainPolicy(live.loadLandTrainPolicyFile());
        const paths = live.livePaths();
        const file = landTrainQueuePath(paths.stateRoot);
        // LAND-NO-SPIN (graphs/policies/land-no-spin.yaml): shard verdict carry ⊕ loop breaker ⊕ stack unstack ⊕ the ONE loop card.
        const { liveNoSpin } = await import('../land-graph/no-spin/live.js');
        const ns = liveNoSpin({ stateRoot: paths.stateRoot, repo: paths.repo });
        const ports = { ...live.livePorts(policy, paths), shardCarry: ns.shardCarry };
        const queueLock = process.env.LAND_TRAIN_QUEUE_LOCK ?? `${file.replace(/\.[^./]+$/, '')}.queue.lk`;
        const queue = fileQueueStore(file, queueLock);
        // Stacked pairs (`<base> <child>|note`) live next to the queue: <queue minus ext>.after, or LAND_TRAIN_STACKS.
        const { fileStackStore, releaseStacks } = await import('../land-graph/train/stacks.js');
        const stackStore = fileStackStore(process.env.LAND_TRAIN_STACKS ?? `${file.replace(/\.[^./]+$/, '')}.after`, queueLock);
        const edges = live.liveStackEdges(paths);
        // SERVE-UPGRADE-SELF-RESTART: the install this process booted from, read now (graphs/policies/serve-upgrade-watch.yaml)
        const suw = await import('../kit/serve-upgrade-watch/index.js');
        const probe = suw.liveInstallProbe();
        const upgradePolicy = suw.loadServeUpgradePolicy();
        const ledger = (e: Record<string, unknown>) => ports.ledger(e);
        const managed = process.env.ELANOUS_LAND_TRAIN_WORKER === '1' && !!process.send;
        delete process.env.ELANOUS_LAND_TRAIN_WORKER;
        const { superviseTrainServe, trainWorker } = await import('../land-graph/train/upgrade-handoff.js');
        if (probe && !managed && upgradePolicy.enabled) {
          process.exitCode = await superviseTrainServe({
            lock: `${file}.serve.lk`,
            versions: resolve(realpathSync(import.meta.dir), '../../../../../'),
            runningDir: probe.running.versionDir,
            runningId: probe.running.id,
            args: process.argv.slice(2),
            startupTimeoutMs: upgradePolicy.drainWarnSec * 1000,
            handoffTimeoutMs: policy.intake.idleSec * 1000,
            ledger,
          });
          return;
        }
        if (managed && !probe) throw new Error('land train worker requires an installed version');
        const upgrade = suw.createUpgradeWatch({ service: 'land-train-serve', probe, policy: upgradePolicy, eventPrefix: 'train', ledger });
        const handoff = managed && probe ? trainWorker({
          identity: probe.running.id, installed: () => probe.installed(), retryMs: upgradePolicy.checkEverySec * 1000, ledger,
          reserveFile: `${file}.handoff.json`,
        }) : undefined;
        await handoff?.ready;
        const res = await serveLandTrain(policy, paths, {
          queue,
          stacks: (reservedPrs) => {
            const read = () => stackStore.read().filter(pair => !reservedPrs.has(pair.child) && !reservedPrs.has(pair.base));
            if (!read().length || !edges.fetchMain()) return;
            releaseStacks({ ...stackStore, ...edges, read, queue, needsMerge: (child, base) => ports.ledger({ event: 'train.stack-needs-merge', child, base }), ledger: (e) => ports.ledger(e),
              childState: (c) => ns.childState(c), stackPolicy: () => ns.stackPolicy(), breaker: ns.breaker, card: ns.card, loopOwner: ns.loopOwner });
          },
          resolve: (prs) => live.resolveCars(prs, paths),
          landed: (pr) => edges.baseLanded(pr),
          reviewAskAhead: live.liveReviewAskAhead(policy, paths),
          ...trainIdentityPorts(live, paths),
          // ELAN-HSC-POOL: the pool plan decides first (elan.stem.plan) · the cold child runs until ELAN-HSC-EXEC-PATH (no live cell source yet)
          repair: stemRepair(live.liveRepair(policy.check.timeoutSec * 1000), { body: policy.intake.repairBody, policy: () => loadStemPolicy(),
            cells: () => [], execPath: false, ledger: (e) => ports.ledger(e), now: () => Date.now() }),
          runTrain: (cars) => runLandTrain(cars, ports, policy),
          ledger: (e) => ports.ledger(e),
          breaker: ns.breaker, card: ns.card, loopOwner: ns.loopOwner,
          handoff,
          upgrade: handoff ? { pending: () => handoff.pending(upgrade.pending()), restart: handoff.retired } : upgrade,
        });
        // A managed worker exits after its own work and parked-car requeues settle.
        if (res.upgrade) process.exit(handoff ? 0 : upgrade.exitCode);
      } catch (e) { console.error(`land train serve: ${e instanceof Error ? e.message : String(e)}`); if (process.send && process.connected) process.disconnect?.(); process.exitCode = 1; }
    });
  train.command('run').argument('<prs...>').option('--json').description('run the land train over these PRs (live lands)')
    .action(async (args: string[], o: { json?: boolean }) => {
      try {
        const { parseLandTrainPolicy } = await import('../land-graph/train/plan.js');
        const { runLandTrain } = await import('../land-graph/train/body.js');
        const live = await import('../land-graph/train/live.js');
        const policy = parseLandTrainPolicy(live.loadLandTrainPolicyFile());
        const paths = live.livePaths();
        const { cars, skipped } = await live.resolveCars(prsOf(args), paths);
        for (const s of skipped) console.error(`LAND_TRAIN skip #${s.pr} · ${s.why}`);
        const res = await runLandTrain(cars, live.livePorts(policy, paths), policy);
        console.log(o.json ? JSON.stringify({ ...res, skipped }) : [
          `land train · ${res.status} · landed ${res.landed.map((l) => '#' + l.pr).join(' ') || '—'} · checks ${res.kpis.checks} (wasted ${res.kpis.wastedChecks}) · checks/landing ${res.kpis.checksPerLanding ?? '-'}`,
          `신선도 제외 ${res.staleDiverts?.length ?? 0} (behind ${res.staleDiverts?.filter(r => r.why === 'behind').length ?? 0} · age ${res.staleDiverts?.filter(r => r.why === 'age').length ?? 0} · conflict ${res.staleDiverts?.filter(r => r.why === 'conflict').length ?? 0} · pretsc ${res.staleDiverts?.filter(r => r.why === 'pretsc-red').length ?? 0})`,
          ...res.culprits.map((c) => `culprit #${c.pr} · ${c.why}`),
          ...res.refused.map((r) => `refused #${r.pr} · ${r.why}`),
          ...res.sentBack.map((s) => `back #${s.pr} · ${s.why}`),
          ...skipped.map((s) => `skip #${s.pr} · ${s.why}`)].join('\n'));
        if (res.status !== 'done') process.exitCode = 1;
      } catch (e) { console.error(`land train run: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
}
