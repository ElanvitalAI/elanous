import { existsSync, readFileSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { fileQueueStore } from '../../../land-graph/train/queue.js';
import { dropQueueLine, queueDropFile, queueDropReader } from '../../../land-graph/train/queue-drop.js';
import { regateRepairs } from '../../../land-graph/train/regate-repair.js';
import { failures as inboxFailures } from '../../../kit/failure-inbox/index.js';
import { liveDeskStore, loadJobKinds, runJobOnce, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { dispatchOnce, finish } from '../../../kit/gate-desk/index.js';
import { join } from 'node:path';
import { loadLandTrainPolicyFile } from '../../../land-graph/train/live.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const sha = (n: number) => n.toString(16).padStart(40, '0');
export async function repairTargetProof(ctx: SimWorldScenarioContext): Promise<string | undefined> {
  // The repair waits for the check on the other server: green → not needed; red → handed over; no result → what the first check had shown counts.
  const cases: { cls: string; core: string[]; second: 'red' | 'green' | 'green-lifts-the-drop' | 'server-fault' | 'taken-back' | 'never-asked'; repair?: string }[] = [
    { cls: 'train-culprit', core: ['failing test'], second: 'red', repair: 'train-culprit' },
    { cls: 'individual-red', core: ['failing test'], second: 'red', repair: 'individual-red' },
    { cls: 'tsc', core: ['tsc exit 1'], second: 'red', repair: 'tsc' },
    { cls: 'train-culprit', core: ['failing test'], second: 'green' },
    { cls: 'train-culprit', core: ['failing test'], second: 'green-lifts-the-drop' },
    { cls: 'train-culprit', core: ['failing test'], second: 'server-fault', repair: 'train-culprit' },
    { cls: 'train-culprit', core: ['failing test'], second: 'taken-back', repair: 'train-culprit' },
    { cls: 'train-culprit', core: ['failing test'], second: 'never-asked', repair: 'train-culprit' },
    { cls: 'no GitHub login', core: ['no GitHub login'], second: 'red', repair: 'regate-failed' },
    { cls: 'no GitHub login', core: ['no GitHub login'], second: 'green' },
    { cls: 'no GitHub login', core: ['no GitHub login'], second: 'server-fault' },
  ];
  const failures: string[] = [];
  for (const [index, scenario] of cases.entries()) {
    const root = join(ctx.universeRoot, `repair-submits-${index}`), seat = join(root, 'seat'), file = join(root, 'queue');
    const queue = fileQueueStore(file), pr = 53971 + index, head = 'e'.repeat(40);
    let now = Date.parse('2026-12-29T13:30:00Z');
    const greenDir = join(seat, 'RES', 'evidence', 'PREGATE-GREEN');
    const path = writePregateReceipt(join(greenDir, `${pr}-${head.slice(0, 12)}-server-a`), { pr, head, host: 'server-a', status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [{ name: 'focused', exit: 0 }] });
    utimesSync(path, (now - 1000) / 1000, (now - 1000) / 1000);
    queue.transact(() => `${pr}|p1 head=${head.slice(0, 12)}\n`);
    const events: Record<string, unknown>[] = [], facts = { head, state: 'OPEN', draft: false, roundCap: false };
    const repairs = regateRepairs(root, file, queue, e => events.push(e), () => now);
    const dropped = await repairs.drop({ pr, head, cls: scenario.cls, core: scenario.core, host: 'server-a', green: true });
    const pendingFile = join(file + '.repairs', `${pr}-${head}.json`);
    const keptOnDrop = existsSync(pendingFile);
    await repairs.flush();
    const keptAfterFlush = existsSync(pendingFile);
    const intake = createGreenIntake({ dir: greenDir, queue, dropped: queueDropReader(queueDropFile(file), { seatState: seat, repo: root }),
      hostRetryRoot: root, ledgerFile: join(root, 'train.jsonl'), now: () => now, ledger: e => events.push(e),
      facts: async () => new Map([[pr, facts]]), readCurrent: () => facts }, { cap: 2, tickMs: 1000, windowMs: 86_400_000 });
    if (scenario.second !== 'never-asked') await intake.sweep();
    const desk = liveDeskStore(root), kinds = loadJobKinds();
    const first = dispatchOnce(desk, kinds, { runnerHost: 'controller', alive: () => true, kill: () => {}, launch: () => 4242,
      room: () => [{ host: 'server-a', free: 1 }, { host: 'server-b', free: 1 }], nowMs: now });
    const job = first.launched[0] && desk.read(first.launched[0].key);
    await repairs.flush();
    const keptWhileRunning = existsSync(pendingFile);
    if (scenario.second === 'never-asked') now += (kinds.kinds.get('pregate-light')!.queuedMaxMin! + 1) * 60_000; // not-policy: unit conversion
    else if (job && scenario.second === 'taken-back') desk.write({ ...job, status: 'cancelled', cancellation: { by: 'GATE-DESK', why: 'expired' } });
    else if (job) finish(desk, job.key, job.attempt, scenario.second === 'server-fault' ? { failed: true, rc: null, why: 'infra no room for a type check' }
      : { rc: scenario.second.startsWith('green') ? 0 : 1, why: 'independent check' }, now + 1000);
    if (scenario.second === 'green-lifts-the-drop') writeFileSync(queueDropFile(file), ''); // as the reader sees it once the green receipt is there
    await repairs.flush();
    const row = inboxFailures(root).find(f => f.kind === 'pr' && f.ref === String(pr) && f.head === head);
    const check = { scenario, dropped, keptOnDrop, keptAfterFlush, keptWhileRunning, host: first.launched[0]?.host, repair: row?.cls, pending: existsSync(pendingFile), events };
    ctx.recorder.event('repair-target-independent-recheck', check);
    if (!dropped || !keptOnDrop || !keptAfterFlush || !keptWhileRunning || first.launched[0]?.host !== (scenario.second === 'never-asked' ? undefined : 'server-b') ||
        row?.cls !== scenario.repair || existsSync(pendingFile) ||
        (!scenario.repair && !events.some(e => e.event === 'train.repair-not-needed' && e.pr === pr && e.why))) failures.push(JSON.stringify(check));
  }
  return failures.length ? failures.join('\n') : undefined;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DROPPED-GREEN-IS-CHECKED-AGAIN',
  title: 'A green car dropped by a broken checking server is checked once on another server',
  async run(ctx) {
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    const failures: string[] = [];
    // Exercise the actual drop book, intake, desk submission, placement and re-admission.
    for (const [index, reason] of ['no GitHub login', 'no room for a type check'].entries()) {
      const root = join(ctx.universeRoot, `queue-${index}`), repo = join(root, 'repo'), seat = join(root, 'seat');
      mkdirSync(repo, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim();
      git('init'); git('config', 'user.email', 'sim@example.test'); git('config', 'user.name', 'sim');
      writeFileSync(join(repo, 'file.ts'), 'export const n = 1;\n'); git('add', '.'); git('commit', '-m', 'base');
      git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
      writeFileSync(join(repo, 'file.ts'), 'export const n = 2;\n'); git('add', '.'); git('commit', '-m', 'change');
      const head = git('rev-parse', 'HEAD'), pr = 53956 + index, file = join(root, 'queue'), queue = fileQueueStore(file);
      const greenDir = join(seat, 'RES', 'evidence', 'PREGATE-GREEN');
      let now = Date.parse('2026-12-29T12:00:00Z');
      const receipt = (host: string, at: number) => {
        const dir = join(greenDir, `${pr}-${head.slice(0, 12)}-${host}`);
        const path = writePregateReceipt(dir, { pr, head, host, ...(host === 'server-b' ? { retryOfHost: 'server-a' } : {}), status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [{ name: 'focused', exit: 0 }] });
        utimesSync(path, at / 1000, at / 1000);
      };
      receipt('server-a', now - 1000);
      queue.transact(() => `${pr}|p1 head=${head.slice(0, 12)}\n`);
      const events: Record<string, unknown>[] = [];
      const drop = dropQueueLine(queue, queueDropFile(file), { pr, head, by: 'TRAIN', why: reason, host: 'server-a', retryEligible: true }, () => new Date(now));
      if (drop) events.push({ event: 'train.queue-drop', ...drop.drop });
      const dropped = queueDropReader(queueDropFile(file), { seatState: seat, repo });
      const facts = { head, state: 'OPEN', draft: false, roundCap: false };
      const intake = createGreenIntake({ dir: greenDir, queue, dropped, hostRetryRoot: root, ledgerFile: join(root, 'train.jsonl'),
        now: () => now, ledger: e => events.push(e), facts: async () => new Map([[pr, facts]]), readCurrent: () => facts },
      { cap: 2, tickMs: 1000, windowMs: 86_400_000 });
      await intake.sweep();
      const desk = liveDeskStore(root), kinds = loadJobKinds();
      const dispatch = dispatchOnce(desk, kinds, { nowMs: now, runnerHost: 'controller', alive: () => true, kill: () => {},
        launch: () => 4242, room: () => [{ host: 'server-a', free: 1 }, { host: 'server-b', free: 1 }] });
      now += 2000;
      const key = dispatch.launched[0]?.key;
      if (key) runJobOnce(root, key, () => now, { execPregateLight: job => runPregateLightJob(job, {
        stateRoot: root, seatState: seat, timeoutMs: 60_000, now: () => now, ratchet: null, ensureCommit: () => ({ ok: true }),
        runRemote: () => ({ kind: 'done', rc: 0, stderr: '', stdout: `__GATE_DESK_PREGATE_BEGIN__\n${JSON.stringify({ head, grade: 'L2', focused: ['src/x.test.ts'], focusedRaw: '1 pass', failure: null, steps: [{ name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }] })}\n__GATE_DESK_PREGATE_END__` }),
      }) });
      await intake.sweep();
      const queued = queue.snapshot();
      const landed: number[] = [];
      const car: Car = { pr, head, files: ['src/feature.ts'], changedLines: 5, priorRefusals: 0,
        receipt: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-server-b` };
      if (queued.includes(`${pr}|`)) await runLandTrain([car], {
        async main() { return sha(1); }, async build(_main, cars) { return { commit: sha(2), merged: [...cars], conflicts: [] }; },
        async check() { return { verdict: 'green', detail: 'green after independent check' }; },
        async land(c) { landed.push(c.pr); return { landed: true, detail: 'landed', mergeSha: sha(3) }; },
        now: () => now, ledger: e => events.push(e),
      }, policy, { root: join(root, 'train') });
      now += 2000;
      const again = dropQueueLine(queue, queueDropFile(file), { pr, head, by: 'TRAIN', why: `second: ${reason}`, host: 'server-b', retryEligible: true }, () => new Date(now));
      if (again) events.push({ event: 'train.queue-drop', ...again.drop });
      const jobCount = desk.list().length;
      await intake.sweep();
      const check = { reason, removed: drop?.removed, queued, landed, dispatch: dispatch.launched, events, again: again?.drop, jobs: desk.list().length };
      ctx.recorder.event('queue-drop-and-retry', check);
      if (!drop?.removed.length || !queued.includes(`${pr}|`) || landed.join(',') !== String(pr) || dispatch.launched.length !== 1 || dispatch.launched[0]?.host !== 'server-b' ||
          !events.some(e => e.event === 'train.dropped-green-retry' && e.from === 'server-a' && e.reason === reason) ||
          again?.drop.retryEligible || queue.snapshot() !== '' || desk.list().length !== jobCount) failures.push(JSON.stringify(check));
    }
    // A server fault on the one desk retry stops there; subsequent desk sweeps do not launch a third check.
    {
      const root = join(ctx.universeRoot, 'retry-fails'), seat = join(root, 'seat'), file = join(root, 'queue');
      const queue = fileQueueStore(file), pr = 53970, head = 'f'.repeat(40), now = Date.parse('2026-12-29T13:00:00Z');
      const greenDir = join(seat, 'RES', 'evidence', 'PREGATE-GREEN');
      const path = writePregateReceipt(join(greenDir, `${pr}-${head.slice(0, 12)}-server-a`), { pr, head, host: 'server-a', status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [{ name: 'focused', exit: 0 }] });
      utimesSync(path, (now - 1000) / 1000, (now - 1000) / 1000);
      queue.transact(() => `${pr}|p1 head=${head.slice(0, 12)}\n`);
      dropQueueLine(queue, queueDropFile(file), { pr, head, by: 'TRAIN', why: 'no GitHub login', host: 'server-a', retryEligible: true }, () => new Date(now));
      const events: Record<string, unknown>[] = [], facts = { head, state: 'OPEN', draft: false, roundCap: false };
      const intake = createGreenIntake({ dir: greenDir, queue, dropped: queueDropReader(queueDropFile(file), { seatState: seat, repo: root }),
        hostRetryRoot: root, ledgerFile: join(root, 'train.jsonl'), now: () => now, ledger: e => events.push(e),
        facts: async () => new Map([[pr, facts]]), readCurrent: () => facts }, { cap: 2, tickMs: 1000, windowMs: 86_400_000 });
      await intake.sweep();
      const desk = liveDeskStore(root), kinds = loadJobKinds(), ports = { runnerHost: 'controller', alive: () => true, kill: () => {}, launch: () => 4242,
        room: () => [{ host: 'server-a', free: 1 }, { host: 'server-b', free: 1 }, { host: 'server-c', free: 1 }] };
      const first = dispatchOnce(desk, kinds, { ...ports, nowMs: now });
      const job = first.launched[0] && desk.read(first.launched[0].key);
      if (job) finish(desk, job.key, job.attempt, { failed: true, rc: null, why: 'infra no room for a type check' }, now + 1000);
      const next = dispatchOnce(desk, kinds, { ...ports, nowMs: now + 2000 });
      await intake.sweep();
      const final = job && desk.read(job.key);
      const check = { first: first.launched, next: next.launched, final, queue: queue.snapshot(), events };
      ctx.recorder.event('second-drop-stops', check);
      if (!job || first.launched[0]?.host !== 'server-b' || next.launched.length || final?.status !== 'failed' ||
          !final.result?.why?.includes('no room for a type check') || queue.snapshot() ||
          !events.some(e => e.event === 'train.dropped-green-stopped' && e.host === 'server-b' && String(e.reason).includes('no room for a type check'))) failures.push(JSON.stringify(check));
    }
    const repairFailure = await repairTargetProof(ctx);
    if (repairFailure) failures.push(repairFailure);
    for (const reason of ['no GitHub login', 'no room for a type check']) {
      // The second server fails the same way: the shipped rule lands the car and names what was not measured (UNMEASURED-DOES-NOT-HOLD);
      // switched off, it goes back with the cause.
      for (const [repeat, lands] of [[false, true], [true, true], [true, false]] as const) {
        const events: Record<string, unknown>[] = [];
        const hosts: string[] = [];
        const landed: number[] = [];
        const car: Car = { pr: 53956, head: sha(53956), files: ['src/feature.ts'], changedLines: 5,
          priorRefusals: 0, receipt: `PREGATE-GREEN/53956-${sha(53956).slice(0, 12)}-first` };
        const ports: TrainPorts = {
          async main() { return sha(1); },
          async build(_main, cars) { return { commit: sha(2), merged: [...cars], conflicts: [] }; },
          async check(_commit, _main, _cars, opts) {
            const host = opts.excluded?.has('server-a') ? 'server-b' : 'server-a';
            hosts.push(host);
            return hosts.length === 1 || repeat
              ? { verdict: 'red', detail: reason, measuredHost: host }
              : { verdict: 'green', detail: 'green', measuredHost: host };
          },
          async land(c) { landed.push(c.pr); return { landed: true, detail: 'landed', mergeSha: sha(3) }; },
          now: () => Date.now(), ledger: e => events.push(e),
        };
        const shipped = parseLandTrainPolicy(loadLandTrainPolicyFile());
        if (!shipped.check.unmeasuredLands) failures.push('the shipped rule lands no longer without a result');
        if (!lands) shipped.check.unmeasuredLands = false;
        const result = await runLandTrain([car], ports, shipped, { root: join(ctx.universeRoot, `${reason.replaceAll(' ', '-')}-${repeat}-${lands}`) });
        ctx.recorder.event('dropped-green', { reason, repeat, lands, hosts, landed, events, result });
        const named = events.some(e => e.event === 'train.unmeasured-lands' && e.what === 'check' && String(e.detail).includes(reason));
        const fault = events.find(e => e.event === 'train.check-host-fault');
        const retry = events.find(e => e.event === 'train.infra_retry');
        if (hosts.join(',') !== 'server-a,server-b' || !fault || fault.host !== 'server-a' || !String(fault.detail).includes(reason) ||
            !retry || retry.from !== 'server-a' || retry.to !== 'server-b' || !String(retry.detail).includes(reason) ||
            named !== (repeat && lands) ||
            (lands ? landed.join(',') !== '53956' : landed.length !== 0 || !result.sentBack.some(s => s.why.includes(reason)))) {
          failures.push(JSON.stringify({ reason, repeat, lands, hosts, landed, events, result }));
        }
      }
    }
    return failures.length ? { ok: false, reason: 'drop retry did not preserve its cause and independent server', diff: failures.join('\n') } : { ok: true };
  },
}];
