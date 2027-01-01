// `eln land train` — LAND-TRAIN-BUNDLE v1 (대표 12-04 05:57 «빠르게 묶음 착지로»): run graphs/land/train.yaml over GREEN PRs.
//   eln land train plan <pr…>   the trains the queue would form (cars · p · deferred) — reads only
//   eln land train run <pr…>    build ⊕ ONE combined check ⊕ back-to-back lands (single writer) · red → riskiest-first isolation
// Queue order = the order given (landing order). Ledger = <stateRoot>/land-graph/train.jsonl.
import { spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { graphLandingClaims, readLedger, withClaimLock } from '../land-graph/land-graph.js';
import type { LandTrainPolicy } from '../land-graph/train/plan.js';
import type { ServeDeps, fileQueueStore } from '../land-graph/train/queue.js';
import type { GreenGitHub, LivePaths } from '../land-graph/train/live.js';
import { readTrainRecheck } from '../land-graph/train/recheck.js';
import { basename, dirname, join, resolve } from 'node:path';
import { HOUR_MS } from '../kit/kpi/index.js';
import type { Command } from 'commander';
import { liveWatch, type LiveWatcher } from '../util/live-watch.js';
import { prsOf, registerLandTrainPlanCommand } from './land-train-cli-commands.js';
import { registerLandTrainHandCommands } from './land-train-hand-cli.js';
import { spawnElanous } from '../instance/spawn-elanous.js';
import { tellSystemJobZeroSuccess } from '../land-graph/train/system-job-zero-success.js';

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

/** Serialize train reservation with the single-PR tick's decision and landing reservation. */
/** TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY: the short claim lock (withClaimLock), not the tick's tick.lock held for a whole tick. */
export function liveClaimTake(stateRoot: string, lock: Parameters<typeof withClaimLock>[2] = {}): NonNullable<ServeDeps['claimTake']> {
  return (cars, take) => withClaimLock(stateRoot, () => {
    const claims = graphLandingClaims(readLedger(stateRoot));
    const { urgentHandedBack } = require('../land-graph/train/hand-back.js') as typeof import('../land-graph/train/hand-back.js');
    const accepted = cars.filter(car => claims.get(car.pr) !== car.head && !urgentHandedBack(stateRoot, car.pr, car.head));
    take(accepted);
    return accepted;
  }, lock) ?? [];
}

export async function serveLandTrain(policy: LandTrainPolicy, paths: LivePaths,
  deps: Omit<ServeDeps, 'queue' | 'wait' | 'greenIntake' | 'greenDeparture'> & { queue: ReturnType<typeof fileQueueStore> },
  clock?: { wait(ms: number): Promise<void> },
  github?: GreenGitHub,
  env = process.env,
  facts?: ReturnType<typeof import('../land-graph/train/live.js').childGreenFacts>,
) {
  const slots = await import('../kit/stage-slots/live.js');
  const { createGreenIntake, watchGreenReceipts } = await import('../land-graph/train/green-intake.js');
  const { liveEndedPrs, liveGreenSource, trainPolicyReader, systemDoor, sharedOpenList } = await import('../land-graph/train/live.js');
  const { runGhCliWithResultAsync } = await import('../git-fs/gh-cli.js');
  const { urgentOutcomePass } = await import('../land-graph/train/urgent-outcome.js');
  const { serveQueue, lastIntakeHolds, lastTimedParks, lastCheapParks, reconcileRestartQueue, RestartQueueUnavailableError, recordedDrillTakeovers, landTrainQueuePath } = await import('../land-graph/train/queue.js');
  const { readMustLandList, readableRelease } = await import('../land-graph/train/must-land.js');
  const { readUrgent, readyUrgent, changeUrgent } = await import('../land-graph/train/urgent.js');
  const { judgeUrgentSwitch, readUrgentTrial, URGENT_ON } = await import('../land-graph/train/urgent-switch.js');
  const { resolveOpsValues } = await import('../kit/ops-values/reader.js');
  const { rowLive } = await import('../kit/ops-values/index.js');
  const { setOpsValue } = await import('../kit/ops-values/door.js');
  const { gitLandCount } = await import('../fed-state/kpi.js');
  const { mainGit } = await import('../fed-state/main-landings.js');
  // LAND-REVIEW-FAIL-BLOCKS-AT-MERGE C2: the recorded drops beside the queue (`eln land train drop`) — the intake never re-adds that PR@head.
  const { queueDropFile, queueDropReader } = await import('../land-graph/train/queue-drop.js');
  const { boardingVerdicts } = await import('../land-graph/train/boarding-verdict.js');
  const queueFile = landTrainQueuePath(paths.stateRoot, env);
  const dropped = queueDropReader(queueDropFile(queueFile), { stateRoot: paths.stateRoot, repo: paths.repo, seatState: paths.seatState });
  const now = deps.now ?? Date.now;
  // Every serve boot is a restart boundary: reconcile cars taken or parked in the previous four hours before any pick.
  let restartRecovery: ReturnType<typeof reconcileRestartQueue>;
  for (let attempt = 0; ; attempt++) {
    try {
      restartRecovery = reconcileRestartQueue(
        deps.queue,
        existsSync(paths.ledgerFile) ? readFileSync(paths.ledgerFile, 'utf8') : '',
        now(),
      );
      break;
    } catch (error) {
      if (!(error instanceof RestartQueueUnavailableError) || attempt >= 49) throw error;
      // Retry after the queue lock's bounded backoff so another serve process can release it.
      await (clock ? clock.wait(100) : new Promise<void>(resolve => setTimeout(resolve, 100)));
    }
  }
  deps.ledger({ event: 'train.serve-restart-reconcile', ...restartRecovery });
  const { regateRepairs } = await import('../land-graph/train/regate-repair.js');
  const repairs = regateRepairs(paths.stateRoot, queueFile, deps.queue, deps.ledger, now, {
    owner: r => systemDoor(paths, { pr: r.pr, head: r.head }, trainPolicyReader(paths.stateRoot)()).proof?.owner?.split('/')[0]?.trim() || 'DSP',
    async send(owner, rows) {
      const { defaultLandDeps } = await import('./land-graph-cli.js');
      defaultLandDeps().post(owner, `[land-train · back to you]\n${rows.map(r => `#${r.pr} @${r.head.slice(0, 12)} — ${r.cls}`).join('\n')}`, { kind: 'request', correlationId: `proof-only:${owner}:${now()}` });
    },
  });
  const inline = liveGreenSource(paths, github, env, policy.check.timeoutSec * 1000);
  const source = facts ? { ...inline, facts } : inline;
  const outcomeView = github ? (pr: number) => Promise.resolve(github.view(pr)) : (pr: number) => runGhCliWithResultAsync(['api', `repos/{owner}/{repo}/pulls/${pr}`], { cwd: paths.repo, timeoutMs: policy.check.timeoutSec * 1000 });
  // TRAIN-STALE-PR-EVICT (graphs/policies/land-train.yaml intake.stale_evict): old PRs refused for one cause N× leave the queue → BRD.
  const se = policy.intake.staleEvict;
  const evictMod = se ? await import('../land-graph/train/stale-evict.js') : undefined;
  const landLedger = join(paths.stateRoot, 'land-graph', 'ledger.jsonl');
  // not-policy: read size — ~24 h of the land body's ledger (12-11: ~16 MB/day) ⊕ the train ledger tail
  const evictRows = () => evictMod!.evictRowsOf(`${readLedgerTail(landLedger, 32 * 1024 * 1024)}\n${readLedgerTail(paths.ledgerFile, 16 * 1024 * 1024)}`);
  // read once per serve process · each new eviction is added as it is written (the green intake asks every sweep)
  let evictedBook: Map<number, { head: string; at: number }> | undefined;
  const evictedNow = () => (evictedBook ??= evictMod!.evictionsOf(evictMod!.evictRowsOf(readLedgerTail(paths.ledgerFile, 16 * 1024 * 1024))));
  const cap = policy.intake.greenReadmitCap;
  if (cap === undefined) throw new Error('land-train policy: intake.green_readmit_cap is required for serve');
  const tickMs = policy.intake.idleSec * 1000;
  const intake = createGreenIntake({ ...deps, ...source, ledgerFile: paths.ledgerFile, dropped,
    ...(evictMod ? { evicted: evictedNow } : {}) }, {
    cap, tickMs, windowMs: policy.train.receiptMaxAgeMin * 60_000,
    ...(policy.intake.greenOrphanLookbackH === undefined ? {} : { orphanLookbackMs: policy.intake.greenOrphanLookbackH * HOUR_MS }),
    ...(policy.intake.greenOrphanPerSweep === undefined ? {} : { orphanPerSweep: policy.intake.greenOrphanPerSweep }),
  });
  let watcher: ReturnType<typeof watchGreenReceipts> | undefined;
  let dirty = true;
  let lastSweep = -Infinity;
  let lastMust: string | undefined;
  const mustLandList = deps.mustLandList ?? (() => readMustLandList(paths.stateRoot, (deps.currentRelease ?? readableRelease)())?.prs ?? null);
  const ended = liveEndedPrs(paths, deps.queue, deps.ledger); let seenOpen = 0, absent = new Set<string>();
  const endedUrgent = (busy: ReadonlySet<number>) => {
    const left = ended(busy), list = sharedOpenList(paths); if (!list?.prs.length || list.fetchedAt <= seenOpen) return left;
    seenOpen = list.fetchedAt; const open = new Set([...list.prs, ...list.skipped ?? []].map(row => row.number));
    const missing = readUrgent(paths.stateRoot).filter(row => row.at <= list.fetchedAt && !open.has(row.pr) && !busy.has(row.pr));
    for (const row of missing) if (absent.has(`${row.pr}@${row.head}@${row.at}`)) changeUrgent(paths.stateRoot, row, true, undefined, row.at);
    absent = new Set(missing.map(row => `${row.pr}@${row.head}@${row.at}`)); return left;
  };
  let wake: (() => void) | undefined;
  const { cheapPending } = await import('../kit/gate-desk/cheap-check.js');
  const { liveDeskStore, doneBellPath } = await import('../kit/gate-desk/live.js');
  const desk = liveDeskStore(paths.stateRoot);
  // The desk removes a finished job a day after its requester collects it. land-train reads its rows in place and never collected them.
  try { (await import('../kit/gate-desk/index.js')).collect(desk, 'land-train'); }
  catch (error) { deps.ledger({ event: 'train.desk-collect-error', error: String(error) }); }
  // The bell only wakes serve. The exact job file decides whether to release each car.
  let bell: LiveWatcher | undefined, rang = false;
  if (!clock) {
    const path = doneBellPath(paths.stateRoot, 'land-train');
    try {
      mkdirSync(dirname(path), { recursive: true });
      bell = liveWatch(dirname(path), { persistent: false }, (_, file) => {
        if (file === null || file === basename(path)) { rang = true; wake?.(); }
      });
      bell.on('error', () => bell?.close());
    } catch { /* the normal idle tick still checks every parked key */ }
  }
  const { during, watchStalls } = await import('../land-graph/train/worker-stall.js');
  const unwatch = clock ? () => {} : watchStalls(row => deps.ledger(row));
  return serveQueue({
    cheapPending: key => cheapPending(desk, key),
    currentPolicy: trainPolicyReader(paths.stateRoot),
    mustLandList,
    urgentList: () => readUrgent(paths.stateRoot),
    urgentReady: (cars, at, observed) => readyUrgent(paths.stateRoot, cars, at, observed),
    ...deps,
    resolve: prs => during('reading the PRs in line', () => deps.resolve(prs)),
    dropForRepair: repairs.drop,
    publishDemand(waiting, oldestWaitMinutes, at) {
      const cap = slots.liveLandSlots({ stateRoot: paths.stateRoot, now: at })?.cap ?? slots.liveStageSlotsPolicy().stages.land!.start;
      if (!slots.recordStageSignal({ at: new Date(at).toISOString(), stage: 'land', source: 'train', waiting, cap,
        done: 0, refused: {}, oldestWaitMinutes }, { path: slots.stageSignalsPath(paths.stateRoot) })) {
        deps.ledger({ event: 'train.demand-write-error', waiting });
      }
    },
    boardingVerdicts: boardingVerdicts(paths.ledgerFile, queueFile),
    previousDrillTakeovers: deps.previousDrillTakeovers ?? (() => recordedDrillTakeovers(
      existsSync(paths.ledgerFile) ? readFileSync(paths.ledgerFile, 'utf8') : '',
    )),
    recentHolds: deps.recentHolds ?? (() => lastIntakeHolds(readLedgerTail(paths.ledgerFile))),
    recentTimedParks: deps.recentTimedParks ?? (() => lastTimedParks(readLedgerTail(paths.ledgerFile))),
    recentCheapParks: deps.recentCheapParks ?? (() => lastCheapParks(readLedgerTail(paths.ledgerFile))),
    greenDeparture: intake.departure,
    endedPrs: endedUrgent,
    ...(se && evictMod ? { staleEvict: evictMod.createStaleEvictPort({
      policy: se, now, rows: evictRows, queue: deps.queue,
      headOf: (pr) => source.headAge(pr), headsOf: (prs) => source.headAges(prs),
      ledger: (e) => {
        deps.ledger(e);
        if (e.event === 'train.stale-evict' && typeof e.pr === 'number' && typeof e.head === 'string') evictedNow().set(e.pr, { head: e.head, at: now() });
      },
      disposition: (row) => appendFileSync(join(paths.stateRoot, 'land-graph', se.dispositionFile), `${JSON.stringify(row)}\n`),
      ...(deps.card ? { card: deps.card } : {}),
    }) } : {}),
    async greenIntake(busy, parked) {
      const current = trainPolicyReader(paths.stateRoot)(), resolved = resolveOpsValues(paths.stateRoot), trial = current.urgentFirst?.on ? null : readUrgentTrial(paths.stateRoot);
      if (current.urgentFirst && (current.urgentFirst.on || trial?.result === 'rollback' && !trial.notified) && !resolved.unreadable) {
        await judgeUrgentSwitch({ root: paths.stateRoot, now: now(), row: resolved.rows.find(row => row.key === URGENT_ON && rowLive(row, now())), compareMin: current.urgentFirst.compareMin,
          count: (from, until) => gitLandCount(new Date(from), new Date(until), mainGit(paths.repo)),
          stop: async (rev, why) => (await setOpsValue({ key: URGENT_ON, value: 0, by: 'TRAIN-MANAGER', why }, { stateRoot: paths.stateRoot, expectedKeyRev: rev })).ok,
          event: trial => { const key = `urgent-trial:${trial.rev}`; mkdirSync(dirname(paths.ledgerFile), { recursive: true });
            if (!existsSync(paths.ledgerFile) || !readFileSync(paths.ledgerFile, 'utf8').includes(`"trialKey":"${key}"`)) appendFileSync(paths.ledgerFile, `${JSON.stringify({ at: new Date(now()).toISOString(), event: 'train.urgent-rollback', trialKey: key, before: trial.before, after: trial.after })}\n`); },
          told: trial => { const key = `urgent-trial:${trial.rev}`; const tell = paths.tell ?? (require('../kit/incident/live.js') as typeof import('../kit/incident/live.js')).msgStoreMail('TRAIN-MANAGER').accept;
            if (tell(key, 'DIRECTOR', `${trial.reason}. Urgent priority was turned off.`, { actionRequired: true }) === null) throw Error('urgent rollback notice was not delivered'); },
        });
      }
      if (!watcher && existsSync(source.dir)) {
        const watchError = (e: unknown) => {
          watcher?.close();
          watcher = undefined;
          deps.ledger({ event: 'train.green-intake-watch-error', error: String(e) });
        };
        try {
          watcher = watchGreenReceipts(source.dir, () => { dirty = rang = true; wake?.(); }, watchError);   // one that comes while it picks ends the next wait too (12-26: seen after 160 s)
        } catch (e) { watchError(e); }
      }
      const at = now();
      // A changed release list must be judged before the next pick, even inside the intake tick.
      // An unreadable list is left to the pick's existing error reporting and fallback.
      let must: string | undefined;
      try { must = JSON.stringify(mustLandList()); } catch { /* preserve the normal fallback */ }
      if (!dirty && must === lastMust && at - lastSweep < tickMs) return;
      lastMust = must;
      dirty = false;
      lastSweep = at;
      try { tellSystemJobZeroSuccess(paths.stateRoot, at, { ledgerFile: paths.ledgerFile, ...(paths.tell ? { mail: paths.tell } : {}) }); } catch { /* observation only */ }
      await repairs.flush();
      try { await urgentOutcomePass(paths.ledgerFile, at, outcomeView); }
      catch (error) { deps.ledger({ event: 'train.urgent-outcome-error', error: String(error).slice(0, 200) }); }
      return during('the intake of green PRs', () => intake.sweep(busy, parked));
    },
    wait: (ms) => clock ? clock.wait(ms) : new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); if (wake === done) wake = undefined; resolve(); };
      const timer = setTimeout(done, ms);
      wake = done;
      if (rang) { rang = false; done(); }
    }),
  }, policy).finally(() => { unwatch(); watcher?.close(); bell?.close(); });
}

export function latestTrainLeverage(tail: string): { pr: number; score: number; reasons: string[] }[] {
  for (const line of tail.trim().split('\n').reverse()) {
    try {
      const row = JSON.parse(line);
      if (row.event === 'train.take' && Array.isArray(row.leverage)) return row.leverage;
      if (row.event === 'train.green-departure' && Number.isFinite(row.score)) {
        return [{ pr: row.pr, score: row.score, reasons: row.reasons }];
      }
    } catch { /* partial ledger line */ }
  }
  return [];
}

// Keep the latest intake decision per PR. A later boarding clears the refusal.
export function latestOpCoreRefusals(tail: string) {
  const latest = new Map<number, { pr: number; head: string; why: string; opCoreRefused: string }>();
  for (const line of tail.split('\n')) {
    try {
      const row = JSON.parse(line);
      if (!Number.isInteger(row?.pr)) continue;
      const { pr, head, why, opCoreRefused } = row;
      if (row.event === 'train.green-intake') latest.delete(pr);
      if (row.event !== 'train.green-intake-skip') continue;
      if ((why === 'round-cap' || why === 'review-fail') && typeof opCoreRefused === 'string' && typeof head === 'string') {
        latest.set(pr, { pr, head, why, opCoreRefused });
      } else if (why !== 'stale-head') latest.delete(pr);
    } catch { /* partial ledger line */ }
  }
  return [...latest.values()];
}

/** ANSWER-FIRST: the hand line has its answer; a process of its own orders the checks. It ends by itself, and a second one beside it orders nothing. */
function measureLater(asked: string[]): void {
  try { spawnElanous(['land', 'train', 'share', '--measure', ...asked], { detached: true, stdio: 'ignore', cwd: process.cwd() }).on('error', () => { /* as below */ }).unref(); } catch { /* the next question orders them */ }
}

/** «proof only» said to the hand line also reaches whoever made the pull request, once for each head. */
async function tellMaker(paths: import('../land-graph/train/live.js').LivePaths, pr: number, asked: string, cls: string, env?: NodeJS.ProcessEnv): Promise<void> {
  const { fileQueueStore, landTrainQueuePath } = await import('../land-graph/train/queue.js'), { regateRepairs } = await import('../land-graph/train/regate-repair.js');
  const head = spawnSync('git', ['-C', paths.repo, 'rev-parse', '--verify', '-q', `${asked}^{commit}`], { encoding: 'utf8' }).stdout.trim();
  if (!/^[a-f0-9]{40}$/.test(head)) throw new Error('its head is not on this machine');
  const file = landTrainQueuePath(paths.stateRoot, env), note = (e: Record<string, unknown>) => { appendFileSync(paths.ledgerFile, `${JSON.stringify({ at: new Date().toISOString(), ...e })}\n`); };
  regateRepairs(paths.stateRoot, file, fileQueueStore(file), note, Date.now).tell({ pr, head, cls });
}

export function registerLandTrainCommand(land: Command, statusIo: {
  paths?: () => LivePaths;
  github?: GreenGitHub;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  print?: (line: string) => void;
  /** orders the checks after the answer · without it a caller with its own paths orders them inside the question */
  measure?: (asked: string[]) => void;
} = {}): void {
  const train = land.command('train').description('Land train — GREEN PRs ride one combined check (ratchet ⊕ tsc ⊕ isolation) and land back to back (graphs/land/train.yaml)');
  registerLandTrainPlanCommand(train);
  registerLandTrainHandCommands(train);   // LAND-HAND-SYSTEM-COMPARE: hand-verdict ⊕ compare
  train.command('urgent').argument('[pr@head]').option('--by <who>').option('--why <text>').option('--drop')
    .description('Request or remove priority for one exact PR head; show the current trial and requests')
    .action(async (target: string | undefined, o: { by?: string; why?: string; drop?: boolean }) => {
      try {
        const live = await import('../land-graph/train/live.js'), urgent = await import('../land-graph/train/urgent.js');
        const paths = statusIo.paths?.() ?? live.livePaths(), print = statusIo.print ?? console.log, at = statusIo.now?.() ?? Date.now();
        if (target) {
          const match = /^#?(\d+)@([0-9a-f]{40})$/u.exec(target); if (!match) throw Error('expected <pr>@<40-digit head>');
          urgent.changeUrgent(paths.stateRoot, { pr: Number(match[1]), head: match[2]!, by: o.by ?? '', why: o.why ?? '', at }, !!o.drop);
          return print(o.drop ? `Urgent request removed: ${target}` : `Urgent request recorded: ${target}`);
        }
        if (o.drop || o.by || o.why) throw Error('provide <pr>@<head> with these options');
        const rows = urgent.readUrgent(paths.stateRoot), trial = (await import('../land-graph/train/urgent-switch.js')).readUrgentTrial(paths.stateRoot);
        const waits = live.mustWaits(paths, rows.map(row => row.pr));
        const recent = readLedgerTail(paths.ledgerFile).split('\n').reverse().flatMap(line => { try { return [JSON.parse(line) as { event?: string; pr?: number; head?: string; why?: string }]; } catch { return []; } });
        print([`Urgent priority: ${live.trainPolicyReader(paths.stateRoot)().urgentFirst?.on ? 'on' : 'off'}`,
          `Since: ${trial ? new Date(trial.since).toISOString() : 'unknown'}; before: ${trial?.before ?? 'unreadable'}; judgment: ${trial ? new Date(trial.judgeAt).toISOString() : 'unknown'}`,
          ...rows.map(row => `#${row.pr}@${row.head} age ${Math.floor((at - row.at) / 60_000)}m: ${waits.find(line => line.includes(`#${row.pr} `))?.trim() ?? recent.find(e => e.pr === row.pr && (!e.head || row.head.startsWith(e.head)) && /parked|hold|refus|skip/.test(e.event ?? ''))?.why ?? 'no known blocker'}`)].join('\n'));
      } catch (e) { console.error(`land train urgent: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
  train.command('status').option('--json').description('Count same-head GREEN PRs outside the queue in the receipt window')
    .action(async (o: { json?: boolean }) => {
      try {
        const { readGreenOutsideQueue } = await import('../land-graph/train/green-status.js');
        const count = await readGreenOutsideQueue(statusIo);
        const paths = statusIo.paths?.() ?? (await import('../land-graph/train/live.js')).livePaths();
        const tail = readLedgerTail(paths.ledgerFile);
        const leverage = latestTrainLeverage(tail);
        const opCoreRefusals = latestOpCoreRefusals(tail);
        const { mainDoesNotParse } = await import('../land-graph/train/parse-before-land.js'), broken = mainDoesNotParse(paths.stateRoot);   // a wrong file of main turns every check red
        const summary = leverage.map(r => `#${r.pr} leverage ${r.score} (${r.reasons.join(', ') || 'no signals'})`);
        for (const r of opCoreRefusals) summary.push(`#${r.pr}@${r.head} ${r.why} · op core waiver refused: ${r.opCoreRefused}`);
        // OPS-VALUE-LAST-CALL: an operating value that ended in the last day and stands on its default again explains a line that stopped moving.
        const { wentBack } = await import('../kit/ops-values/expiry-notice.js'), { showRows } = await import('../kit/ops-values/door.js');
        const ended = wentBack(showRows({ stateRoot: paths.stateRoot, ...(statusIo.now ? { now: new Date(statusIo.now()) } : {}) }).rows, (statusIo.now?.() ?? Date.now()) - 86_400_000); // not-policy: one day of the table
        for (const v of ended) summary.push(`${v.key} went back to its default ${JSON.stringify(v.after)} at ${v.until} (was ${JSON.stringify(v.value)})`);
        const { readJson } = await import('../kit/homeostasis/ledger.js');
        const sample = readJson<{ head?: string }>(join(paths.stateRoot, 'land-rail', 'main-age.json'));
        const { mainStatus } = await import('../land-graph/train/main-status.js');
        const main = sample?.head ? mainStatus(paths.stateRoot, new Date(statusIo.now?.() ?? Date.now()), sample.head) : undefined;
        if (main?.summary) summary.push(main.summary);
        (statusIo.print ?? console.log)(o.json ? JSON.stringify({ greenOutsideQueue: count, leverage, opCoreRefusals, ...(main ? { main } : {}), ...(broken.length ? { mainDoesNotParse: broken } : {}), ...(ended.length ? { wentBack: ended } : {}) })
          : [...broken, `GREEN PRs outside the queue: ${count}`, ...summary].join('\n'));
      } catch (e) { console.error(`land train status: ${String(e)}`); process.exitCode = 1; }
    });
  // LAND-SYSTEM-SHARE: the hand line asks here before each round. Any share above 0 means the system may take every PR it is
  // otherwise allowed to land; 0 turns system landing off. An answer that cannot be read is `unread`, never `hand`.
  train.command('share').alias('takes').argument('[pr@head...]', 'ask per PR: prints `<pr> system`, `<pr> hand <why>`, or `<pr> unread` — the hand line may land only what this says is its own')
    .description('Whose pull request this is. Any share above 0: the system may take every PR it is allowed to land; 0 turns system landing off. Asking about a PR also orders its check when it is the system\'s: ask about a few at a time')
    .option('--measure', 'order the checks of these PRs and answer nothing (the question starts this by itself)')
    .action(async (asked: string[], o: { measure?: boolean }) => {
      try {
        const { carriedHere, holdsReceipt, livePaths, nothingToLand, systemTakes, trainPolicyReader } = await import('../land-graph/train/live.js');
        const paths = statusIo.paths?.() ?? livePaths(), print = o.measure ? () => {} : statusIo.print ?? console.log;
        // One at a time: a round that finds the door taken orders nothing, and the next question asks again.
        const lock = join(paths.stateRoot, 'land-graph', 'share-measure.lock'), { tryAdvisoryFileLock } = await import('../storage/advisory-file-lock.js');
        const mine = o.measure ? tryAdvisoryFileLock(lock) : undefined; if (mine === null) return;
        const order: string[] = [], inline = !!o.measure || (!!statusIo.paths && !statusIo.measure);
        if (!asked.length) return print(String(trainPolicyReader(paths.stateRoot)().systemSharePct));
        let deps: import('../land-graph/land-graph.js').LandDeps | undefined; const { defaultLandDeps } = await import('./land-graph-cli.js');
        const unread: string[] = [];
        for (const one of asked) {
          const [, pr, head] = /^#?(\d+)@([0-9a-f]{12,40})$/i.exec(one) ?? [];
          if (!pr) throw new Error(`not <pr>@<head>: ${one}`);
          const over = nothingToLand(paths, Number(pr), head!);
          if (over) { print(`${pr} hold ${over}`); continue; }
          const carried = carriedHere(paths, Number(pr), head!);
          if (carried) { print(`${pr} hold ${carried}`); continue; }
          let why = '';
          try { why = systemTakes(paths, Number(pr), head!, { ledgerFile: paths.ledgerFile, ...(statusIo.now ? { now: statusIo.now() } : {}), holds: (n, h) => holdsReceipt(deps ??= defaultLandDeps(), paths, n, h), ...(inline ? {} : { later: (n: number, h: string) => { order.push(`${n}@${h}`); } }) }); }
          catch (e) { const reason = String(e instanceof Error ? e.message : e).slice(0, 160); unread.push(reason); print(`${pr} unread ${reason}`); continue; }
          if (/cannot be read|unreadable/i.test(why)) { unread.push(why); print(`${pr} unread ${why}`); continue; }
          print(why.startsWith('proof only:') ? `${pr} hold ${why}` : why ? `${pr} hand ${why}` : `${pr} system`);
          if (!o.measure && why.startsWith('proof only:')) await tellMaker(paths, Number(pr), head!, why, statusIo.env).catch(e => console.error(`land train share: #${pr} was not told: ${String(e).slice(0, 160)}`));
        }
        if (order.length) (statusIo.measure ?? measureLater)(order);
        if (unread.length) { const { alarmUnread } = await import('../land-graph/train/hand-back.js'); alarmUnread(paths.stateRoot, paths.ledgerFile, unread, statusIo.now?.() ?? Date.now()); }
      } catch (e) { console.error(`land train share: ${String(e)}`); process.exitCode = 1; }
    });
  train.command('sisters').description('Open PRs whose cell or scene has landed by another PR, and what main still lacks of each (nothing is closed)').option('--json').action(async (o: { json?: boolean }) => {
    const { readSisters, sisterTable } = await import('../land-graph/train/landed-sisters.js'), { livePaths } = await import('../land-graph/train/live.js');
    const book = readSisters((statusIo.paths?.() ?? livePaths()).stateRoot), rows = Object.values(book.rows), print = statusIo.print ?? console.log;
    print(o.json ? JSON.stringify(book) : [...sisterTable(rows), ...(book.notRead?.length ? [`not read yet: ${book.notRead.map(n => `#${n}`).join(' ')}`] : []), `${rows.length} open PRs have a landed sister`].join('\n'));
  });
  // LAND-REVIEW-FAIL-BLOCKS-AT-MERGE C2: the one door to take a PR@head off the lane with a reason the green intake honors.
  train.command('drop').argument('<pr>').requiredOption('--head <sha>', 'the head being dropped (12–40 hex) — a new head boards again')
    .requiredOption('--reason <text>', 'why (shown on every intake skip)').option('--by <seat>', 'who drops', process.env.ELANOUS_TRACK ?? 'OP').option('--json')
    .description('take a PR off the lane queue for this head and record why (<queue>.drops.jsonl) — the green intake never re-adds that PR@head')
    .action(async (pr: string, o: { head: string; reason: string; by: string; json?: boolean }) => {
      try {
        const live = await import('../land-graph/train/live.js');
        const { fileQueueStore, landTrainQueuePath } = await import('../land-graph/train/queue.js');
        const { dropQueueLine, queueDropFile } = await import('../land-graph/train/queue-drop.js');
        const paths = statusIo.paths?.() ?? live.livePaths();
        const file = landTrainQueuePath(paths.stateRoot, statusIo.env);
        const now = () => new Date(statusIo.now?.() ?? Date.now());
        const res = dropQueueLine(fileQueueStore(file), queueDropFile(file), { pr: Number(pr), head: o.head, by: o.by, why: o.reason }, now);
        if (!res) throw new Error('queue lock busy — nothing written, retry');
        appendFileSync(paths.ledgerFile, `${JSON.stringify({ at: res.drop.at, event: 'train.queue-drop', pr: res.drop.pr, head: res.drop.head,
          by: res.drop.by, why: res.drop.why, removed: res.removed, kept: res.kept })}\n`);
        (statusIo.print ?? console.log)(o.json ? JSON.stringify({ ...res.drop, removed: res.removed, kept: res.kept })
          : [`dropped #${res.drop.pr} @${res.drop.head.slice(0, 12)} by ${res.drop.by} · ${res.drop.why}`,
            res.removed.length ? `  removed: ${res.removed.join(' ')}` : '  removed: none (no line for this head · the drop is recorded)',
            ...(res.kept.length ? [`  kept (another head): ${res.kept.join(' ')}`] : [])].join('\n'));
      } catch (e) { console.error(`land train drop: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
  // RAIL-WAIT-TRAIN-MERGE-IDLE: the OP composition hold — the one door (never edit the file by hand · never traffic-hold.sh).
  const hold = train.command('hold').description('OP composition hold — stops only NEW trains boarding (in-flight trains · lands · the upgrade release run on) · <queue>.composition-hold.json · not traffic-hold.sh');
  const holdCtx = async () => {
    const live = await import('../land-graph/train/live.js');
    const { landTrainQueuePath } = await import('../land-graph/train/queue.js');
    const { compositionHoldPath } = await import('../land-graph/train/composition-hold.js');
    const paths = statusIo.paths?.() ?? live.livePaths();
    return { paths, file: compositionHoldPath(landTrainQueuePath(paths.stateRoot, statusIo.env)), now: statusIo.now?.() ?? Date.now(), print: statusIo.print ?? console.log };
  };
  hold.command('set').requiredOption('--reason <text>', 'why (shown in status and the ledger)').requiredOption('--minutes <n>', 'how long, 1..1440 — a hold always ends')
    .option('--by <seat>', 'who holds', process.env.ELANOUS_TRACK ?? 'OP').option('--json')
    .action(async (o: { reason: string; minutes: string; by: string; json?: boolean }) => {
      try {
        const { file, print, paths } = await holdCtx();
        const { setCompositionHold } = await import('../land-graph/train/composition-hold.js');
        mkdirSync(dirname(paths.ledgerFile), { recursive: true });
        // Serialize publication with liveClaimTake's final hold read, train.take and dequeue.
        const set = withClaimLock(paths.stateRoot, () =>
          setCompositionHold(file, { reason: o.reason, minutes: Number(o.minutes), by: o.by }, statusIo.now?.() ?? Date.now()));
        if (!set) throw new Error('claim lock busy, retry hold set');
        appendFileSync(paths.ledgerFile, `${JSON.stringify({ at: set.at, event: 'train.composition-hold-set', by: set.by, reason: set.reason, until: set.until })}\n`);
        print(o.json ? JSON.stringify({ file, ...set }) : `composition hold set by ${set.by} until ${set.until} · ${set.reason}\n  file: ${file}\n  stops NEW trains only · the serve reads it at its next pick (≤ idle_sec)`);
      } catch (e) { console.error(`land train hold set: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
  hold.command('rm').option('--by <seat>', 'who lifts', process.env.ELANOUS_TRACK ?? 'OP').option('--json').action(async (o: { by: string; json?: boolean }) => {
    try {
      const { file, now, print, paths } = await holdCtx();
      const { clearCompositionHold } = await import('../land-graph/train/composition-hold.js');
      const removed = clearCompositionHold(file);
      if (removed) mkdirSync(dirname(paths.ledgerFile), { recursive: true });
      if (removed) appendFileSync(paths.ledgerFile, `${JSON.stringify({ at: new Date(now).toISOString(), event: 'train.composition-hold-rm', by: o.by })}\n`);
      print(o.json ? JSON.stringify({ file, removed }) : removed ? `composition hold removed by ${o.by} · boarding resumes at the next pick\n  file: ${file}` : `no composition hold file · nothing removed\n  file: ${file}`);
    } catch (e) { console.error(`land train hold rm: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
  });
  hold.command('status').option('--json').action(async (o: { json?: boolean }) => {
    try {
      const { file, now, print } = await holdCtx();
      const { readCompositionHold } = await import('../land-graph/train/composition-hold.js');
      let state: Record<string, unknown>;
      try {
        const h = readCompositionHold(file, now);
        state = h ? { state: 'held', ...h } : { state: 'none' };
      } catch (e) { state = { state: 'INVALID', error: String(e instanceof Error ? e.message : e) }; process.exitCode = 1; }
      print(o.json ? JSON.stringify({ file, ...state }) : state.state === 'held' ? `HELD until ${state.until} by ${state.by ?? '?'} · ${state.reason}\n  file: ${file}` : state.state === 'none' ? `no composition hold (boarding open)\n  file: ${file}` : `INVALID hold file — boarding stopped; fix with \`hold rm\` then \`hold set\`\n  ${state.error}`);
    } catch (e) { console.error(`land train hold status: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
  });
  // LAND-RELEASE-MUST-FIRST: official command for the release-scoped must-land PR list (stored as ops-value).
  const must = train.command('must').description('Release must-land PR list (ordered · release-scoped · ops-value land-train.yaml#intake.release_must_land)');
  must.command('set').argument('<prs...>', 'PR numbers in boarding order').requiredOption('--release <version>', 'release version this list belongs to')
    .option('--by <seat>', 'who writes (ops-values.yaml writers)', process.env.ELANOUS_TRACK ?? 'OP')
    .option('--why <text>', 'reason', 'release must-land order').option('--until <iso>', 'optional ISO expiry').option('--json')
    .action(async (args: string[], o: { release: string; by: string; why: string; until?: string; json?: boolean }) => {
      try {
        const live = await import('../land-graph/train/live.js');
        const { MUST_LAND_KEY, formatMustLandValue } = await import('../land-graph/train/must-land.js');
        const { setOpsValue } = await import('../kit/ops-values/door.js');
        const paths = statusIo.paths?.() ?? live.livePaths();
        const prs = prsOf(args);
        if (!o.why?.trim()) throw new Error('an explicit reason is required');
        const untilMs = o.until ? Date.parse(o.until) : null;
        if (o.until && !Number.isFinite(untilMs)) throw new Error(`invalid --until timestamp: ${o.until}`);
        const value = formatMustLandValue(o.release, prs);
        const res = await setOpsValue({ key: MUST_LAND_KEY, value, by: o.by, why: o.why, untilMs }, { stateRoot: paths.stateRoot });
        if (!res.ok) throw new Error(res.error ?? 'setOpsValue failed');
        mkdirSync(dirname(paths.ledgerFile), { recursive: true });
        appendFileSync(paths.ledgerFile, `${JSON.stringify({ at: new Date(statusIo.now?.() ?? Date.now()).toISOString(), event: 'train.must-land-set', release: o.release, prs, by: o.by, why: o.why, rev: res.rev })}\n`);
        (statusIo.print ?? console.log)(o.json ? JSON.stringify({ ok: true, release: o.release, prs, rev: res.rev })
          : `must-land set for ${o.release}: ${prs.map(n => `#${n}`).join(' ')} (rev ${res.rev})`);
        // The list gives a place, not a landing: say at once which of them cannot land now, and why (12-24: four stood on the list and nobody was told).
        if (!o.json) for (const line of live.mustWaits(paths, prs)) (statusIo.print ?? console.log)(line);
      } catch (e) { console.error(`land train must set: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
  must.command('clear').option('--by <seat>', 'who clears', process.env.ELANOUS_TRACK ?? 'OP')
    .option('--why <text>', 'reason', 'release must-land cleared').option('--json')
    .action(async (o: { by: string; why: string; json?: boolean }) => {
      try {
        const live = await import('../land-graph/train/live.js');
        const { MUST_LAND_KEY } = await import('../land-graph/train/must-land.js');
        const { unsetOpsValue } = await import('../kit/ops-values/door.js');
        const paths = statusIo.paths?.() ?? live.livePaths();
        const res = await unsetOpsValue(MUST_LAND_KEY, o.by, o.why, { stateRoot: paths.stateRoot });
        if (!res.ok) throw new Error(res.error ?? 'unsetOpsValue failed');
        mkdirSync(dirname(paths.ledgerFile), { recursive: true });
        appendFileSync(paths.ledgerFile, `${JSON.stringify({ at: new Date(statusIo.now?.() ?? Date.now()).toISOString(), event: 'train.must-land-clear', by: o.by, why: o.why, rev: res.rev })}\n`);
        (statusIo.print ?? console.log)(o.json ? JSON.stringify({ ok: true, rev: res.rev }) : `must-land cleared (rev ${res.rev})`);
      } catch (e) { console.error(`land train must clear: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
  must.command('show').option('--json').action(async (o: { json?: boolean }) => {
    try {
      const live = await import('../land-graph/train/live.js');
      const { readMustLandList, readableRelease } = await import('../land-graph/train/must-land.js');
      const paths = statusIo.paths?.() ?? live.livePaths();
      const current = readableRelease();
      const active = current === null ? null : readMustLandList(paths.stateRoot, current, { now: statusIo.now?.() });
      const raw = readMustLandList(paths.stateRoot, undefined, { now: statusIo.now?.() });
      const out = active ? { state: 'active' as const, current, ...active }
        : raw ? { state: 'other-release' as const, current, ...raw }
        : { state: 'none' as const, current };
      (statusIo.print ?? console.log)(o.json ? JSON.stringify(out)
        : out.state === 'active' ? `must-land (${out.release}): ${out.prs.map(n => `#${n}`).join(' ')}`
        : out.state === 'other-release' ? `must-land inactive (belongs to ${out.release}, current is ${current ?? 'unreadable'})`
        : `no must-land list (current ${current ?? 'unreadable'})`);
    } catch (e) { console.error(`land train must show: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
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
        const { opsNumber } = await import('../kit/ops-values/reader.js');
        const upgradePolicy = { ...suw.loadServeUpgradePolicy(), drainWarnSec: opsNumber('serve-upgrade-watch.yaml#drain_warn_sec', paths.stateRoot) };
        const ledger = (e: Record<string, unknown>) => ports.ledger(e);
        const managed = process.env.ELANOUS_LAND_TRAIN_WORKER === '1' && !!process.send;
        delete process.env.ELANOUS_LAND_TRAIN_WORKER;
        const { superviseTrainServe, trainWorker } = await import('../land-graph/train/upgrade-handoff.js');
        const { readCompositionHold: compositionHoldFile, compositionHoldPath: compositionHoldPathOf } = await import('../land-graph/train/composition-hold.js');
        if (!managed) {
          process.exitCode = await superviseTrainServe({
            lock: `${file}.serve.lk`,
            versions: resolve(realpathSync(import.meta.dir), '../../../../../'),
            runningDir: probe?.running.versionDir ?? '',
            runningId: probe?.running.id ?? 'source',
            preserveCleanExit: !probe || !upgradePolicy.enabled,
            ...(!probe ? { directEntry: resolve(import.meta.dir, '../land-graph/train/upgrade-worker.ts') } : {}),
            args: process.argv.slice(2),
            startupTimeoutMs: upgradePolicy.drainWarnSec * 1000,
            handoffTimeoutMs: policy.intake.idleSec * 1000,
            stallSec: policy.intake.stallSec,
            requeueStalled: lines => {
              if (!lines.length) return;
              if (!queue.transact(before => {
                const existing = new Set(before.split('\n').map(line => Number(line.split('|', 1)[0])));
                const missing = lines.filter(line => !existing.has(line.pr));
                return missing.length ? missing.map(line => `${line.pr}|${line.note.replace(/\n/g, ' ')}\n`).join('') + before : undefined;
              })) throw new Error('queue lock busy during stall recovery');
            },
            ledger,
          });
          return;
        }
        const upgrade = suw.createUpgradeWatch({ service: 'land-train-serve', probe, policy: upgradePolicy, eventPrefix: 'train', ledger });
        let drain: Promise<void> | undefined;
        const handoff = managed ? trainWorker({
          identity: probe?.running.id ?? 'source', installed: () => probe?.installed(), retryMs: upgradePolicy.checkEverySec * 1000, ledger,
          reserveFile: `${file}.handoff.json`,
        }) : undefined;
        await handoff?.ready;
        const landDeps = (await import('./land-graph-cli.js')).defaultLandDeps();
        const { trainDepartureLease } = await import('../land-graph/train/serve-fence.js');
        const { individualLane } = await import('../land-graph/train/individual.js');
        const individual = individualLane(ports, paths.seatState);
        ports.ledger = individual.trainLedger;
        const { childMainStatus } = await import('../land-graph/train/main-refresh.js');
        const stopMain = childMainStatus({ retryMs: opsNumber('main-red.yaml#poll_sec', paths.stateRoot) * 1000, ledger });
        const reader = policy.intake.resolve?.mode === 'child'
          ? live.childResolve({ timeoutMs: policy.intake.resolve.timeoutSec * 1000, parts: () => opsNumber('land-train.yaml#intake.resolve.parts', paths.stateRoot), clashes: found => live.askLookClashes(paths, found, ledger), observe: e => ledger({ event: `train.reader-${e.event}`, pid: e.pid, ms: e.ms, questions: e.questions }) }) : undefined;
        const res = await serveLandTrain(policy, paths, {
          individual,
          notOurs: (car, urgent) => live.systemTakes(paths, car.pr, car.head, undefined, urgent),
          outside: (pr, head, p) => live.outsideShare(paths, pr, head, p),
          readNow: car => live.readNow(paths, car),
          headsNow: prs => live.readSharedPrHeads(paths, prs),
          heldPrs: () => live.heldPrs(paths.stateRoot),
          cannotBoard: prs => live.cannotBoard(paths, prs),
          queue,
          mainRatchet: ports.mainRatchet,
          asides: ports.asides,
          claimTake: liveClaimTake(paths.stateRoot),
          workers: () => live.trainWorkers(policy.intake.workers, paths.stateRoot),
          departureLease: trainDepartureLease,
          stacks: (reservedPrs) => {
            const read = () => stackStore.read().filter(pair => !reservedPrs.has(pair.child) && !reservedPrs.has(pair.base));
            if (!read().length || !edges.fetchMain()) return;
            releaseStacks({ ...stackStore, ...edges, read, queue, needsMerge: (child, base) => ports.ledger({ event: 'train.stack-needs-merge', child, base }), ledger: (e) => ports.ledger(e),
              childState: (c) => ns.childState(c), stackPolicy: () => ns.stackPolicy(), breaker: ns.breaker, card: ns.card, loopOwner: ns.loopOwner });
          },
          // TRAIN-SERVE-LOOP-STARVE: policy intake.resolve = child → the pick's / unpark's resolve runs in `land train resolve` (an
          // await: the serve keeps reaping shard and land children) · inline = the old in-process resolve (rollback switch)
          resolve: reader ?? ((prs) => live.resolveCars(prs, paths, landDeps, undefined, undefined, { ledger, rehome: landDeps.rehome })),
          landed: (pr) => edges.baseLanded(pr),
          reviewAskAhead: live.liveReviewAskAhead(policy, paths),
          ...trainIdentityPorts(live, paths),
          recheckAsked: () => readTrainRecheck(paths.stateRoot),
          // Only reuse this process on a routable worker with a warm checkout. Keep the writer guard on both paths.
          repair: stemRepair(live.liveRepair(policy.check.timeoutSec * 1000), { body: policy.intake.repairBody, policy: () => loadStemPolicy(),
            cells: () => {
              const { resourceFacts, hostsFor } = require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js');
              const { liveFleetIdentity, sameFleetHost } = require('../worker/fleet-hq.js') as typeof import('../worker/fleet-hq.js');
              const host = require('node:os').hostname() as string;
              if (liveFleetIdentity(host).hqIdentity !== 'other') return [];
              const facts = resourceFacts({ fresh: true });
              const worker = hostsFor('ta-launch', { facts }).find(h => sameFleetHost(h, host));
              return worker && require('node:fs').existsSync(paths.repo) && !facts.hosts.find(h => h.host === worker)?.preemptible
                ? [{ id: worker, host: worker, hostClass: 'fleet', lineage: 'stem', jobs: 0 }] : [];
            },
            execPath: (_cell, car) => live.liveRepair(policy.check.timeoutSec * 1000, { stateRoot: paths.stateRoot,
              spawnRepair: async pr => {
                const { runWarmSmartMerge } = await import('./land-graph-cli.js');
                const result = await runWarmSmartMerge(pr, car.head);
                return { rc: 0, out: JSON.stringify(result) };
              } })(car), ledger: (e) => ports.ledger(e), now: () => Date.now() }),
          runTrain: (cars, hooks) => runLandTrain(cars, ports, hooks?.pickPolicy ?? policy, hooks),
          rememberDrillCase: ports.rememberLesson,
          ledger: (e) => ports.ledger(e),
          breaker: ns.breaker, card: ns.card, loopOwner: ns.loopOwner,
          handoff: handoff && {
            ...handoff, get wake() { return handoff.wake; },
            async release(next, reservations) {
              const accepted = await handoff.release(next, reservations);
              if (accepted) drain = stopMain();
              return accepted;
            },
          },
          compositionHold: () => compositionHoldFile(compositionHoldPathOf(file)),
          upgrade: handoff ? { pending: () => handoff.pending(upgrade.pending()), restart: handoff.retired } : upgrade,
        }, undefined, undefined, process.env, policy.intake.resolve?.mode === 'child' // inline = the old in-process read (same rollback switch)
          ? live.childGreenFacts({ timeoutMs: policy.intake.resolve.timeoutSec * 1000 }) : undefined).finally(() => { reader?.close(); return drain ?? stopMain(); });
        // A managed worker exits after its own work and parked-car requeues settle.
        if (res.upgrade) process.exit(handoff ? 0 : upgrade.exitCode);
      } catch (e) { console.error(`land train serve: ${e instanceof Error ? e.message : String(e)}`); if (process.send && process.connected) process.disconnect?.(); process.exitCode = 1; }
    });
  // TRAIN-SERVE-LOOP-STARVE: the serve's resolve, in its own process (one JSON line `{"cars":[…],"skipped":[…]}` · the same ledger
  // effects as the inline resolve: train.receipt-regate · train.receipt-carried rows ⊕ the receipt desk rehome)
  train.command('resolve').argument('<prs...>').option('--json').option('--share <n>', 'one of n children that read a window together: it may order a n-th of the re-gates of a look', Number).option('--diagnose', 'also name the cars the intake refuses (culprit · receipt predates departure · repeat-cap) in `blocked`')
    .description('resolve these queue PRs into train cars (the serve child · read-only but for the regate/carry rows)')
    .action(async (args: string[], o: { diagnose?: boolean; share?: number }) => {
      try {
        const { parseLandTrainPolicy } = await import('../land-graph/train/plan.js');
        const live = await import('../land-graph/train/live.js');
        const policy = parseLandTrainPolicy(live.loadLandTrainPolicyFile());
        const paths = live.livePaths();
        const ports = live.livePorts(policy, paths);
        const landDeps = (await import('./land-graph-cli.js')).defaultLandDeps();
        const res = await live.resolveCars(prsOf(args), paths, landDeps, undefined, undefined, { ledger: (e) => ports.ledger(e), clashesLater: (o.share ?? 1) > 1,
          rehome: landDeps.rehome && o.share && o.share > 1 ? { ...landDeps.rehome, perTickMax: Math.max(1, Math.floor(landDeps.rehome.perTickMax / o.share)) } : landDeps.rehome });
        // LAND-TRAIN-DIAG-SHARED-JUDGE: the serve child never passes --diagnose (its line shape is unchanged)
        const blocked = o.diagnose ? [...live.diagnoseIntakeBlocks(res.cars, paths, policy.intake.greenReadmitCap)].map(([pr, why]) => ({ pr, why })) : undefined;
        process.stdout.write(`${JSON.stringify(blocked ? { ...res, blocked } : res)}\n`);
      } catch (e) { console.error(`land train resolve: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
  train.command('main-status').description('keep the check of main going (the serve child · ends with the serve or on SIGTERM, after the check at work)')
    .action(async () => {
      const live = await import('../land-graph/train/live.js');
      const { serveMainStatus } = await import('../land-graph/train/main-refresh.js');
      const paths = live.livePaths();
      const stop = serveMainStatus(paths.stateRoot, live.mainVerifier(paths.stateRoot, [], paths.repo));
      await new Promise<void>(end => { process.once('SIGTERM', end); process.once('SIGINT', end); process.once('disconnect', end); });
      await stop();
      process.exit(0);
    });
  train.command('intake-facts').argument('<prs...>').option('--no-rounds').description('read the GREEN intake facts of these PRs (the serve child · read-only)')
    .action(async (args: string[], o: { rounds: boolean }) => {
      try {
        const live = await import('../land-graph/train/live.js');
        process.stdout.write(`${live.greenFactsLine(await live.liveGreenSource(live.livePaths()).facts(prsOf(args), o.rounds))}\n`);
      } catch (e) { console.error(`land train intake-facts: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
  train.command('run').argument('<prs...>').option('--json').description('run the land train over these PRs (live lands)')
    .action(async (args: string[], o: { json?: boolean }) => {
      try {
        const { parseLandTrainPolicy } = await import('../land-graph/train/plan.js');
        const { runLandTrain } = await import('../land-graph/train/body.js');
        const live = await import('../land-graph/train/live.js');
        const policy = parseLandTrainPolicy(live.loadLandTrainPolicyFile());
        const { paths, file } = await holdCtx();
        const { readCompositionHold } = await import('../land-graph/train/composition-hold.js');
        const checkBoarding = () => {
          const held = readCompositionHold(file, statusIo.now?.() ?? Date.now());
          if (held) throw new Error(`composition held until ${held.until} · ${held.reason}`);
        };
        checkBoarding();
        const { cars, skipped } = await live.resolveCars(prsOf(args), paths);
        for (const s of skipped) console.error(`LAND_TRAIN skip #${s.pr} · ${s.why}`);
        const ports = live.livePorts(policy, paths);
        let boarded: typeof cars = [];
        const pin = await ports.mainRatchet.pin();
        const eligible = [...cars].sort((a, b) => Number(b.pr === pin) - Number(a.pr === pin));
        liveClaimTake(paths.stateRoot)(eligible, accepted => {
          checkBoarding(); // Resolution and ratchet checks may have awaited a new hold.
          boarded = accepted;
          if (accepted.length) ports.ledger({ event: 'train.take', prs: accepted.map(c => c.pr) });
        });
        for (const c of eligible) if (!boarded.includes(c)) skipped.push({ pr: c.pr, why: 'single-PR claim or claim lock busy', transient: true });
        let res;
        try {
          res = await runLandTrain(boarded, ports, policy);
          // One-shot runs have no serveQueue consumer to forward confirmed failures.
          if (res.culprits.length) {
            const { culpritRepair } = await import('../land-graph/train/queue.js');
            const { submitRepair } = await import('../land-graph/train/regate-repair.js');
            for (const car of res.culprits) {
              const ticket = await submitRepair(culpritRepair(car), paths.stateRoot, ports.now());
              ports.ledger({ event: 'train.recovery', pr: car.pr, head: car.head, ticket: ticket.id });
            }
          }
        }
        finally { if (boarded.length) ports.ledger({ event: 'train.serve-done', cars: boarded.map(c => c.pr) }); }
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
