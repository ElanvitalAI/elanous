// `eln land train` — LAND-TRAIN-BUNDLE v1 (대표 12-04 05:57 «빠르게 묶음 착지로»): run graphs/land/train.yaml over GREEN PRs.
//   eln land train plan <pr…>   the trains the queue would form (cars · p · deferred) — reads only
//   eln land train run <pr…>    build ⊕ ONE combined check ⊕ back-to-back lands (single writer) · red → riskiest-first isolation
// Queue order = the order given (landing order). Ledger = <stateRoot>/land-graph/train.jsonl.
import type { Command } from 'commander';

const prsOf = (args: readonly string[]): number[] => {
  const prs = args.map((a) => Number(a.replace(/^#/, '')));
  if (!prs.length || prs.some((n) => !Number.isSafeInteger(n) || n <= 0)) throw new Error('PR numbers required (eln land train run 123 456 …)');
  return [...new Set(prs)];
};

export function trainIdentityPorts(live: Pick<typeof import('../land-graph/train/live.js'), 'liveReviewSettled' | 'liveSameReceiptIdentity'>, paths: { stateRoot: string; repo: string }) {
  return {
    reviewSettled: live.liveReviewSettled(paths.stateRoot, paths.repo),
    sameIdentity: live.liveSameReceiptIdentity(paths.repo),
  };
}

export function registerLandTrainCommand(land: Command): void {
  const train = land.command('train').description('Land train — GREEN PRs ride one combined check (ratchet ⊕ tsc ⊕ isolation) and land back to back (graphs/land/train.yaml)');
  train.command('plan').argument('<prs...>').option('--json').description('the trains these PRs would form (reads only)')
    .action(async (args: string[], o: { json?: boolean }) => {
      try {
        const { parseLandTrainPolicy, composeTrain, carRisk } = await import('../land-graph/train/plan.js');
        const live = await import('../land-graph/train/live.js');
        const policy = parseLandTrainPolicy(live.loadLandTrainPolicyFile());
        const { cars, skipped } = await live.resolveCars(prsOf(args));
        const trains: { cars: { pr: number; p: number }[]; pGreen: number; deferred: unknown[] }[] = [];
        let rest = cars;
        while (rest.length) {
          const t = composeTrain(rest, policy);
          trains.push({ cars: t.train.map((c) => ({ pr: c.pr, p: carRisk(c, policy) })), pGreen: t.pGreen, deferred: t.deferred });
          const aboard = new Set(t.train.map((c) => c.pr));
          rest = rest.filter((c) => !aboard.has(c.pr));
        }
        console.log(o.json ? JSON.stringify({ trains, skipped }) : [
          ...trains.map((t, i) => `train ${i + 1} · Π p ${t.pGreen} · ${t.cars.map((c) => `#${c.pr}(${c.p})`).join(' ')}`),
          ...skipped.map((s) => `skip #${s.pr} · ${s.why}`)].join('\n'));
      } catch (e) { console.error(`land train plan: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
  train.command('serve').option('--json').description('serve the lane queue file (LAND_TRAIN_QUEUE · `PR|note` lines · its flock) — up to intake.workers trains in flight with disjoint files · sent-back cars go back to the queue head')
    .action(async () => {
      try {
        if (!process.env.LAND_TRAIN_QUEUE) throw new Error('LAND_TRAIN_QUEUE (the queue file) is required');
        const { parseLandTrainPolicy } = await import('../land-graph/train/plan.js');
        const { runLandTrain } = await import('../land-graph/train/body.js');
        const { stemRepair, loadStemPolicy } = await import('../kit/elan-stem/index.js');
        const { fileQueueStore, landTrainQueuePath, serveQueue } = await import('../land-graph/train/queue.js');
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
        const upgrade = suw.createUpgradeWatch({ service: 'land-train-serve', probe: suw.liveInstallProbe(), policy: suw.loadServeUpgradePolicy(),
          eventPrefix: 'train', ledger: (e) => ports.ledger(e) });
        const res = await serveQueue({
          queue,
          stacks: () => {
            if (!stackStore.read().length || !edges.fetchMain()) return;
            releaseStacks({ ...stackStore, ...edges, queue, needsMerge: (child, base) => ports.ledger({ event: 'train.stack-needs-merge', child, base }), ledger: (e) => ports.ledger(e),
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
          wait: (ms) => new Promise((r) => setTimeout(r, ms)),
          breaker: ns.breaker, card: ns.card, loopOwner: ns.loopOwner,
          upgrade,
        }, policy);
        // drained for a newer install: exit so launchd KeepAlive / systemd Restart=on-failure starts the new code
        if (res.upgrade) process.exit(upgrade.exitCode);
      } catch (e) { console.error(`land train serve: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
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
