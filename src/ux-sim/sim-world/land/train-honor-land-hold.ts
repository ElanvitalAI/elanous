// TRAIN-HONOR-LAND-HOLD (0.4.16 P0 · 12-15 04:20 KST): the night reviewer held #45971 (`eln land hold --by OP` · r1 core#4.2 open)
// at 18:15Z; the land graph still decided «land» at 18:36Z and the train took it at 19:11Z → landed 9ad74d80. Every lane reads the
// hold through vetoFor → holdVerdict, which honored only the veto owner (JUD): all 17 holds on file were by OP → «ignored (not veto
// owner)». And the green intake had no hold check at all (#46083 taken off hq-lane came back as «p1 green-intake» 2 min later).
//   A  the train's boarding door (real resolveCars ⊕ real serveQueue): a held PR on a p0 line with a GREEN receipt boards 0× · its line
//      stays · parked «held» · after `land unhold` it boards on the SAME head · an OP hold whose reason says «security» still binds ·
//      a hold by a seat that is neither the veto owner nor the HQ seat stays ignored (and says so)
//   B  the green intake (real liveGreenSource facts ⊕ real createGreenIntake): a held PR with a GREEN receipt is queued 0× · one
//      «held» skip row per PR@head — not one per sweep, not one per receipt (two receipts of different heads), not again after a
//      restart (replayed from the ledger) · the first sweep after the unhold queues it
//   C  (#46526 r1 ①) an out-of-window (orphan) same-head GREEN of a held PR is not marked seen → the first sweep after the unhold queues it
//   Every PR has a commit of its own and an `origin` that knows it, so only its hold can stop it, not the rule about carried commits. Both ways
//   are walked: HELD, FREE and TC_MARK change an ordinary file (the express way) · HELD_SEC changes a sign-in file (the way with every check)
//   D  the fleet conductor's ready door (real nodePass ⊕ the live held port fleetPrHeld): a PASS draft held by a land hold or a held
//      label stays a draft · the free one is readied · after the unhold the next tick readies it
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { localGitLatestPath, type LocalGitLatestState } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { clearHold, holdVerdict, readHolds, setHold, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { fleetPrHeld, loadFleetConductorPolicy, nodePass, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { liveGreenSource, liveLane, loadLandTrainPolicyFile, resolveCars, type GreenGitHub, type LivePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { fileQueueStore, parseQueue, serveQueue, type QueueLine, type ServeDeps } from '../../../land-graph/train/queue.js';
import type { TrainRunResult } from '../../../land-graph/train/body.js';
import { evaluateLandVetoes } from '../../../org/land-authority.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const HELD = 45971;        // r1 core open · OP hold (the 12-15 reason)
const HELD_SEC = 46031;    // OP hold whose reason carries the word «security» (was read as a security veto → ignored)
const FREE = 46493;        // its train-mate, no hold
const TC_MARK = 46494;     // a mark by a seat that may not hold (TC) — recorded, ignored
const INTAKE = 46083;      // held PR the reviewer took off hq-lane
const ORPHAN = 46297;      // held PR whose only GREEN is older than the intake window

const result = (over: Partial<TrainRunResult>): TrainRunResult =>
  ({ status: 'done', path: [], runId: undefined, landed: [], refused: [], culprits: [], sentBack: [], deferred: [], trains: [], human: [], ...over }) as TrainRunResult;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-HONOR-LAND-HOLD',
  title: 'A land hold by the HQ seat stops the train boarding door and the green intake; unhold boards the same head',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const repo = join(stateRoot, 'repo');
    mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'main', '--allow-empty');
    const main = git('rev-parse', 'HEAD');
    const now = Date.now();
    const prs = [HELD, HELD_SEC, FREE, TC_MARK, INTAKE, ORPHAN];
    const fileOf = (n: number) => n === HELD_SEC ? `src/oauth/${n}.ts` : `src/sim/${n}.ts`;
    const slug = 'sim/origin', origin = join(stateRoot, `${slug}.git`);   // the shared snapshot is kept under the name of its origin
    mkdirSync(dirname(origin), { recursive: true });
    git('init', '-q', '--bare', origin);
    git('remote', 'add', 'origin', origin);
    git('push', '-q', 'origin', `${main}:refs/heads/main`);
    git('update-ref', 'refs/remotes/origin/main', main);
    const heads = new Map(prs.map(n => {
      git('checkout', '-q', '--detach', main);
      mkdirSync(dirname(join(repo, fileOf(n))), { recursive: true });
      writeFileSync(join(repo, fileOf(n)), `export const pr = ${n};\n`);
      git('add', fileOf(n));
      git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', `PR ${n}`);
      git('push', '-q', 'origin', `HEAD:refs/pull/${n}/head`);
      return [n, git('rev-parse', 'HEAD')] as const;
    }));
    git('checkout', '-q', '--detach', main);
    const headOf = (n: number) => heads.get(n) ?? main;
    const snapshot: LocalGitLatestState = {
      v: 1, slug, repo, mainRef: 'refs/remotes/origin/main', mainSha: main, prRefPrefix: 'refs/remotes/origin/pr',
      prHeads: Object.fromEntries(heads), lastOkAt: now, lastTryAt: now, lastError: null,
      lastFailure: null, lastRecovery: null, refreshes: 1, failures: 0,
    };
    const snapshotPath = localGitLatestPath(stateRoot, { slug, cwd: repo });
    mkdirSync(dirname(snapshotPath), { recursive: true });
    writeFileSync(snapshotPath, JSON.stringify(snapshot));
    const paths: LivePaths = {
      seatState: stateRoot, stateRoot, repo, tools: repo, ledgerFile: join(stateRoot, 'train.jsonl'),
      landLock: join(stateRoot, 'land.lock'), predictorFile: join(stateRoot, 'predictor.json'), knowhowFile: join(stateRoot, 'knowhow.md'),
    };
    const pr = (number: number): PrInfo => ({ number, head: headOf(number), base: 'main', draft: false, state: 'OPEN', title: `Sim PR ${number}`, author: 'sim', files: [fileOf(number)] });
    const deps: Pick<LandDeps, 'stateRoot' | 'now' | 'prNow' | 'receipt' | 'reviewHold'> = {
      stateRoot, now: () => new Date(now),
      async prNow(number) { return pr(number); },
      receipt: (_pr, head) => ({ dir: join(stateRoot, 'green'), head, host: 'sim', focused: [], rawDir: stateRoot }),
      reviewHold: () => ({ admit: true, via: 'clear', why: 'Sim review cleared' }),
    };

    setHold(stateRoot, HELD, 'r1 코어 미닫힘(core#4.2: 기존 보드 텍스트·버튼·컴포넌트에 text 없음) — 작성자 수리 뒤 since-review · 밤 목자', 'OP');
    setHold(stateRoot, HELD_SEC, 'security · fail-closed 계약 위반 의심 — 작성 손 수리 뒤 unhold', 'OP');
    const land = (verb: 'hold' | 'unhold', n: number, ...args: string[]) =>
      simCli(['--test', stateRoot, '--config-dir', stateRoot, 'land', verb, String(n), ...args], {
        mode: 'spawn', stateRoot, allowPaths: [['land', verb]], env: { ELANOUS_TRACK: 'OP' },
      });
    const tcHold = await land('hold', TC_MARK, '--reason', 'TC thinks this should wait', '--by', 'TC');
    setHold(stateRoot, INTAKE, 'r1 코어 미닫힘(core#4.6) — 작성자 수리 뒤 since-review', 'OP');
    setHold(stateRoot, ORPHAN, 'r1 코어 미닫힘(core#10.1) — 작성자 수리 뒤 since-review', 'OP');

    // ── A · the boarding door: p0 lines with GREEN receipts · the serve loop picks · HELD is lifted after 3 ticks
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    let lines: QueueLine[] = [HELD, HELD_SEC, FREE, TC_MARK].map(n => ({ pr: n, note: `p0 head=${headOf(n).slice(0, 12)} receipt=${n}-${headOf(n).slice(0, 12)}-sim` }));
    let t = 0; let ticks = 0; const events: Record<string, unknown>[] = []; const landed: number[] = [];
    const boardedWhileHeld: number[] = [];
    const releasedHeads: string[] = [];
    const linesWhileHeld: number[][] = [];
    const serve: ServeDeps = {
      queue: { read: () => lines, take: (taken) => { lines = lines.filter(l => !taken.includes(l.pr)); }, requeue: (back) => { lines = [...back, ...lines]; } } as ServeDeps['queue'],
      resolve: (numbers) => resolveCars(numbers, paths, deps as LandDeps, undefined, () => null),
      runTrain: async (cars: readonly Car[]) => {
        if (ticks < 3) boardedWhileHeld.push(...cars.map(c => c.pr));
        else releasedHeads.push(...cars.filter(c => c.pr === HELD).map(c => c.head));
        landed.push(...cars.map(c => c.pr));
        return result({ landed: cars.map(c => ({ pr: c.pr, head: c.head, train: 1 })) });
      },
      ledger: (e) => { events.push(e); },
      wait: async (ms) => {
        ticks++; t += ms;
        if (ticks <= 3) linesWhileHeld.push(lines.map(l => l.pr));
        if (ticks === 3) {
          const lift = await land('unhold', HELD);
          if (lift.exitCode !== 0) throw new Error(lift.stderr);
        }
      },
      now: () => t,
      stop: () => landed.includes(HELD) || ticks > 80,
    };
    await serveQueue(serve, policy);
    const parkedRow = events.find(e => e.event === 'train.parked' && e.pr === HELD);
    const tcVerdict = holdVerdict(readHolds(stateRoot)[String(TC_MARK)]);

    // ── B · the green intake: a GREEN receipt for the held PR · two sweeps held · unhold · one sweep
    const github: GreenGitHub = {
      listPrs: async () => prs.map(number => ({ number })),
      prNow: async number => ({ head: headOf(number), state: 'OPEN', draft: false }),
      heads: (numbers) => new Map(numbers.map(n => [n, headOf(n)])),
      head: headOf,
      view: number => ({ ok: true, stdout: Buffer.from(JSON.stringify({ head: { sha: headOf(number) }, state: 'open', draft: false, merged_at: null })) }),
    };
    const source = liveGreenSource(paths, github, process.env, 60_000);
    const oldHead = 'a'.repeat(40);   // a second receipt of the same PR on an older head
    writePregateReceipt(join(source.dir, `${INTAKE}-${oldHead.slice(0, 12)}-sim`), { pr: INTAKE, head: oldHead, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    writePregateReceipt(join(source.dir, `${INTAKE}-${headOf(INTAKE).slice(0, 12)}-sim`), { pr: INTAKE, head: headOf(INTAKE), status: 'LIGHT_PASS_NOT_FULL_GATE' });
    const queueFile = join(stateRoot, 'hq-lane.queue');
    writeFileSync(queueFile, '');
    const queue = fileQueueStore(queueFile);
    const ledgerFile = join(stateRoot, 'train-intake.jsonl');
    const ledger = (row: Record<string, unknown>) => appendFileSync(ledgerFile, JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n');
    const rowsOf = () => readFileSync(ledgerFile, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>);
    const intakeDeps = { ...source, queue, ledger, ledgerFile };
    const intake = createGreenIntake(intakeDeps, { cap: 3, windowMs: 3_600_000, tickMs: 1000 });
    await intake.sweep();
    await intake.sweep();
    await createGreenIntake(intakeDeps, { cap: 3, windowMs: 3_600_000, tickMs: 1000 }).sweep();   // a restart
    const queuedWhileHeld = parseQueue(queue.snapshot()).map(l => l.pr);
    const heldRows = rowsOf().filter(r => r.event === 'train.green-intake-skip' && r.why === 'held');
    clearHold(stateRoot, INTAKE);
    await intake.sweep();
    const afterUnhold = parseQueue(queue.snapshot());

    // ── C · an orphan (out-of-window) GREEN of a held PR · held sweep · unhold · the first sweep queues it
    const orphanDir = join(source.dir, `${ORPHAN}-${headOf(ORPHAN).slice(0, 12)}-sim`);
    writePregateReceipt(orphanDir, { pr: ORPHAN, head: headOf(ORPHAN), status: 'LIGHT_PASS_NOT_FULL_GATE' });
    const twoHoursAgo = (Date.now() - 2 * 3_600_000) / 1000;
    utimesSync(join(orphanDir, 'receipt.json'), twoHoursAgo, twoHoursAgo);
    const orphanQueueFile = join(stateRoot, 'orphan-lane.queue');
    writeFileSync(orphanQueueFile, '');
    const orphanQueue = fileQueueStore(orphanQueueFile);
    const orphanIntake = createGreenIntake({ ...source, queue: orphanQueue, ledger: () => {}, ledgerFile: join(stateRoot, 'orphan-intake.jsonl') },
      { cap: 3, windowMs: 60_000, tickMs: 1000, orphanLookbackMs: 86_400_000 });
    await orphanIntake.sweep();
    const orphanQueuedWhileHeld = parseQueue(orphanQueue.snapshot()).map(l => l.pr).filter(n => n === ORPHAN);
    clearHold(stateRoot, ORPHAN);
    await orphanIntake.sweep();
    const orphanAfterUnhold = parseQueue(orphanQueue.snapshot()).map(l => l.pr).filter(n => n === ORPHAN);

    // ── D · the fleet conductor's ready door
    const conductorDir = join(stateRoot, 'fleet-conductor');
    mkdirSync(conductorDir, { recursive: true });
    const row = (n: number) => ({ pr: n, cell: null, world: null, version: null, state: 'pass', head: main, host: 'h', tried: ['h'], requeues: 0, at: '2026-12-15T00:00:00Z' });
    writeFileSync(join(conductorDir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: { 46610: row(46610), 46611: row(46611), 46612: row(46612) } }));
    setHold(stateRoot, 46610, 'r1 코어 미닫힘 — fleet PR', 'OP');
    const readied: number[] = [];
    const conductorPorts = {
      prView: (n: number) => ({ state: 'OPEN', isDraft: !readied.includes(n), head: main, title: `fleet ${n}`, labels: n === 46611 ? ['hold:review'] : [] }),
      prReady: (n: number) => { readied.push(n); return true; },
      held: (n: number, v: { title?: string; labels?: readonly string[] }) => fleetPrHeld(stateRoot, n, v),
    } as unknown as ConductorPorts;
    const conductor: ConductorDeps = { dir: conductorDir, now: new Date(), runId: 'sim', policy: loadFleetConductorPolicy(), ports: conductorPorts };
    const firstPass = await nodePass(conductor);
    const readiedWhileHeld = [...readied];
    clearHold(stateRoot, 46610);
    await nodePass({ ...conductor, now: new Date(Date.now() + 60_000) });

    const observed = {
      // A
      express: prs.filter(n => liveLane([fileOf(n)], stateRoot, new Date(now)) === null),
      everyCheck: prs.filter(n => liveLane([fileOf(n)], stateRoot, new Date(now)) === 'security-4'),
      boardedWhileHeld: boardedWhileHeld.sort(),
      heldLineKept: linesWhileHeld.length === 3 && linesWhileHeld.every(l => l.includes(HELD)),
      parkedWhy: typeof parkedRow?.why === 'string' && /held: hold by OP: r1 코어/.test(parkedRow.why),
      heldBoardedAfterUnholdSameHead: releasedHeads.length === 1 && releasedHeads[0] === headOf(HELD) && events.some(e => e.event === 'train.unpark' && e.pr === HELD && e.head === headOf(HELD)),
      securityWordHoldBoarded: landed.includes(HELD_SEC),
      opSecurityVetoBlocks: evaluateLandVetoes([{ seat: 'OP', kind: 'security-veto' }]).blocked,
      opNoGoBlocks: evaluateLandVetoes([{ seat: 'OP', kind: 'no-go' }]).blocked,
      tcCliIgnored: tcHold.exitCode === 0 && tcHold.stdout.includes('hold by TC ignored'),
      tcMarkBoarded: landed.includes(TC_MARK),
      tcMarkSaysIgnored: tcVerdict.block === null && /ignored/.test(tcVerdict.ignored ?? ''),
      // B
      intakeQueuedWhileHeld: queuedWhileHeld,
      heldSkipRows: heldRows.length,
      heldSkipNamesHold: /hold by OP: r1 코어 미닫힘\(core#4\.6\)/.test(String(heldRows[0]?.hold ?? '')),
      intakeAfterUnhold: afterUnhold.map(l => `${l.pr}|${l.note.split(' ').slice(0, 3).join(' ')}`),
      heldRowMatches: heldRows.every(r => r.pr === 46083 && r.head === headOf(INTAKE).slice(0, 12)),
      // C
      orphanQueuedWhileHeld, orphanAfterUnhold,
      // D
      conductorReadiedWhileHeld: readiedWhileHeld,
      conductorSkippedHeld: Object.entries((firstPass as { skipped?: Record<string, string> }).skipped ?? {}).map(([n, why]) => `${n}:${why.split(' ').slice(0, 3).join(' ')}`).sort(),
      conductorReadiedAfterUnhold: readied,
    };
    const expected = {
      express: [HELD, FREE, TC_MARK, INTAKE, ORPHAN],
      everyCheck: [HELD_SEC],
      boardedWhileHeld: [46493, 46494],
      heldLineKept: true,
      parkedWhy: true,
      heldBoardedAfterUnholdSameHead: true,
      securityWordHoldBoarded: false,
      opSecurityVetoBlocks: false,
      opNoGoBlocks: false,
      tcCliIgnored: true,
      tcMarkBoarded: true,
      tcMarkSaysIgnored: true,
      intakeQueuedWhileHeld: [],
      heldSkipRows: 1,
      heldSkipNamesHold: true,
      intakeAfterUnhold: [`46083|p1 green-intake head=${headOf(INTAKE).slice(0, 12)}`],
      heldRowMatches: true,
      orphanQueuedWhileHeld: [], orphanAfterUnhold: [ORPHAN],
      conductorReadiedWhileHeld: [46612],
      conductorSkippedHeld: ['46610:held: land hold', '46611:held: label hold:review'],
      conductorReadiedAfterUnhold: [46612, 46610],
    };
    ctx.recorder.event('land.train-honor-land-hold', observed);
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true } : { ok: false, diff: (Object.keys(expected) as (keyof typeof expected)[]).filter(k => JSON.stringify(observed[k]) !== JSON.stringify(expected[k]))
        .map(k => `${k}: expected ${JSON.stringify(expected[k])}, observed ${JSON.stringify(observed[k])}`).join(' · ')
        + ` · the train said: ${JSON.stringify(events.slice(0, 12)).slice(0, 1800)}` };
  },
}];
