import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveTrainRepo, portableHostPathLive } from '../../kit/host-paths/live.js';
import { appendJsonl, readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { opsNumber } from '../../kit/ops-values/reader.js';
import { liveReviewIo } from '../../kit/stage-ledger/review-live.js';
import { projectReviewLedger, requestReview, reviewSubject } from '../../kit/stage-ledger/review.js';
import { liveRepairConductorFleet } from '../../kit/elan-implement/live.js';
import { elanGoalContract } from '../../kit/fleet-conductor/external-goal.js';
import { liveBoard } from '../../ux-sim/elan-sim/sweep/board.js';
import { gateRemoteHostCap, placementRemoteHosts, prepareRemoteRun, realGateRemoteRunner, resolveGateRemoteSettings, type RemoteRunOutcome } from '../../self-implement/gate-remote.js';
import { launchRemote, markCollected, pollRemote } from '../../kit/gate-desk/detached.js';
import { spawnElanousSync } from '../../instance/spawn-elanous.js';
import { getUserConfig } from '../../user-config/reader.js';
import { workerMarket } from '../../kit/resource-facts/spot-fact.js';
import { readLedgerIndex } from '../land-graph.js';
import { SUITE_PROCESS_KILLED, compareFailures, type TestRun } from '../../kit/gate-desk/failure-compare.js';
import { ratchetIncident } from './main-red-state.js';
import { closeWideChecks, wideCheckDue } from '../../kit/gate-desk/cheap-check.js';
import { fileDeskStore } from '../../kit/gate-desk/index.js';
import { deskRoot } from '../../kit/gate-desk/paths.js';

// CLEAR-SWEEP-FREES-SLOT. Until 12-22 this graph held one of HQ's six tick slots for two hours of every four, waiting on ssh, and never
// once finished a verdict: the whole suite and the whole world list each hit their 60 minutes, and a cut run was written down as RED.
// Now each check is cut into pieces that run detached on gate hosts. A tick starts or collects pieces and returns; the run's state is
// `land-graph/clear-run.json`. A piece says «fail» only when it ran to its end. A dead host, a cut run or no host is «unknown».
const CHECKS = ['typecheck', 'suite', 'worlds'] as const;
type Check = typeof CHECKS[number];
type Head = { pr: number; head: string };
type Batch = { at: string; pending: Head[] };
type Result = { outcome: string; at?: string; main?: string; why?: string; cells?: string[]; repairs?: string[]; pending?: Head[];
  failing?: string[]; fresh?: string[]; unknown?: string[] };
type Context = { input: { vars: { stateRoot: string } }; outputs: Record<string, Result> };
export interface Piece { check: Check; index: number; of: number; state: 'queued' | 'running' | 'ok' | 'fail' | 'unknown'; tries: number;
  id?: string; host?: string; startedAt?: string; why?: string; failing?: string[]; avoid?: string[] }
interface Run { at: string; main: string; batch: Result; pieces: Piece[]; done?: boolean }
/** What a piece prints as its last line on the gate host. */
interface PieceReport { ran: number; failing: string[]; cut?: string }

const REPORT = '__CLEAR_PIECE__=';
const knob = (key: string, root: string): number => opsNumber(`clear-sweep.yaml#${key}`, root);
const handle = (p: Piece) => ({ id: p.id!, host: p.host!, ssh: realGateRemoteRunner.ssh.bind(realGateRemoteRunner), timeoutMs: 60_000 }); // not-policy: one ssh call bound

/** One verdict from a finished remote run: only a printed report can be «ok» or «fail». */
export function readPiece(o: RemoteRunOutcome): Pick<Piece, 'state' | 'why' | 'failing'> {
  if (o.kind !== 'ran') {
    if (o.kind === 'busy') return { state: 'unknown', why: 'host busy' };
    const interrupted = o.stage === 'run-timeout' || o.stage === 'memory' || o.stage === 'killed';
    const file = interrupted ? lastSuiteFile(o.stderr ?? '') : undefined;
    return { state: 'unknown', why: interrupted
      ? `${o.reason.slice(0, 200)}; test file: ${file ?? 'unknown'}` : o.reason.slice(0, 300) };
  }
  const out = o.stdout.toString();
  const line = out.split('\n').reverse().find(l => l.startsWith(REPORT));
  if (!line) return { state: 'unknown', why: `rc ${o.rc} without a report: ${(out + o.stderr.toString()).trim().slice(-300)}` };
  try {
    const rep = JSON.parse(line.slice(REPORT.length)) as PieceReport;
    if (o.rc !== 0 || !Number.isSafeInteger(rep.ran) || rep.ran < 0 || !Array.isArray(rep.failing)
      || rep.failing.some(f => typeof f !== 'string' || !f)) return { state: 'unknown', why: 'invalid piece report' };
    if (rep.cut) return { state: 'unknown', why: rep.cut, failing: rep.failing };
    if (!rep.ran) return { state: 'unknown', why: 'empty piece report' };
    return rep.failing.length ? { state: 'fail', failing: rep.failing } : { state: 'ok' };
  } catch { return { state: 'unknown', why: 'invalid piece report' }; }
}

/** Full-suite shards need a measured large fixed server or spot host (never a Mac or unverified host). */
export function suiteHosts(hosts: string[], facts: readonly import('../../kit/resource-facts/types.js').HostFact[]): string[] {
  return hosts.filter(host => {
    const fact = facts.find(f => f.host.toLowerCase() === host.split('@').at(-1)!.toLowerCase());
    if (!fact || fact.hq || fact.tags?.includes('os:macos') || fact.tags?.includes('os:windows')) return false;
    const market = workerMarket(fact);
    if (market !== 'fixed' && market !== 'spot') return false;
    const capacity = fact.guardian?.capacity as { memGb?: unknown } | undefined;
    const ram = fact.spotProfile?.ramGiB ?? capacity?.memGb;
    return typeof ram === 'number' && Number.isFinite(ram) && ram >= 64;
  });
}

export function clearHosts(p: Piece, main: string, ports: {
  placement: typeof placementRemoteHosts;
  facts: () => readonly import('../../kit/resource-facts/types.js').HostFact[];
}): string[] {
  const hosts = ports.placement(p.check === 'typecheck' ? 'tsc' : 'test-run', `${main}${p.check}${p.index}`);
  return p.check === 'suite' ? suiteHosts(hosts, ports.facts()) : hosts;
}

const live = {
  pin() {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: liveTrainRepo(), encoding: 'utf8' }).trim();
    git('fetch', '-q', '--no-write-fetch-head', 'origin', 'refs/heads/main:refs/remotes/origin/main');
    return git('rev-parse', 'refs/remotes/origin/main^{commit}');
  },
  hosts: (p: Piece, main: string) => clearHosts(p, main, {
    placement: placementRemoteHosts,
    facts: () => {
      const { resourceFacts } = require('../../kit/resource-facts/facts.js') as typeof import('../../kit/resource-facts/facts.js');
      return resourceFacts({ fresh: true }).hosts;
    },
  }),
  launch(p: Piece, main: string, root: string): { state: 'running' } | { state: 'unknown'; why: string } {
    const settings = resolveGateRemoteSettings(getUserConfig().gateRemote);
    const timeoutMs = knob('check_minutes', root) * 60_000;
    const prepared = prepareRemoteRun({ repo: liveTrainRepo(), host: p.host!, mirror: settings.mirror, commit: main, mainCommit: main,
      argv: ['bun', 'src/land-graph/train/clear-sweep.ts', 'piece', p.check, String(p.index), String(p.of)],
      timeoutMs, hostCap: gateRemoteHostCap(settings, p.host!), installPwa: true }, realGateRemoteRunner, true);
    if (prepared.kind === 'infra') return { state: 'unknown', why: prepared.reason };
    const l = launchRemote(handle(p), prepared.script, { keepDays: knob('keep_days', root), deadlineMs: Date.now() + timeoutMs });
    return l.kind === 'pending' ? { state: 'running' } : { state: 'unknown', why: l.reason };
  },
  poll(p: Piece, main: string): ReturnType<typeof pollRemote> { return pollRemote({ ...handle(p), retireMissing: false }, main); },
  collected(p: Piece): void { markCollected(handle(p)); },
  alarm(body: string): void {
    const r = spawnElanousSync(['msg', 'post', '--from', 'TRAIN-MANAGER', '--to', 'DIRECTOR', '--kind', 'report', '--body', body], { encoding: 'utf8', timeout: 60_000 }); // not-policy: one door call bound
    if (r.status !== 0) throw Error(`msg post rc ${r.status}: ${String(r.stderr).slice(-200)}`);
  },
  async judge(stateRoot: string) {
    const { KIND_RUNNERS } = await import('../../loop-agent/v3/kind-runners.js');
    const { summary, text } = await KIND_RUNNERS['judge-butler.tick']!({ stateRoot });
    const tick = summary as { signed?: string[]; partial?: boolean };
    return { outcome: tick.signed && !tick.partial ? 'ok' : 'error', signed: tick.signed, why: text };
  },
};

/** One short step of the open run: collect what finished, start what fits. Never waits. */
export function advance(run: Run, root: string, ports: Pick<typeof live, 'hosts' | 'launch' | 'poll' | 'collected'>, now: Date): void {
  const settle = (p: Piece, r: Pick<Piece, 'state' | 'why' | 'failing'>): void => {
    if (r.state === 'unknown') {
      p.avoid = [...new Set([...(p.avoid ?? []), p.host!])];
      if (p.tries < knob('piece_tries', root)) { Object.assign(p, { state: 'queued', why: r.why, id: undefined, host: undefined, startedAt: undefined }); return; }
    }
    Object.assign(p, r);
  };
  const late = (knob('check_minutes', root) + knob('late_grace_minutes', root)) * 60_000;
  for (const p of run.pieces.filter(x => x.state === 'running')) {
    const o = ports.poll(p, run.main);
    const age = +now - Date.parse(p.startedAt!);
    if (o.kind === 'pending' || (o.kind === 'missing' && age < 120_000)) { // not-policy: a launch may still be creating its folder
      if (age > late) settle(p, { state: 'unknown', why: `no result after ${Math.round(age / 60_000)} min on ${p.host}` });
      continue;
    }
    settle(p, o.kind === 'missing' ? { state: 'unknown', why: `the run is gone from ${p.host}` } : readPiece(o));
    if (o.kind !== 'missing') ports.collected({ ...p, host: p.host });
  }
  for (const p of run.pieces.filter(x => x.state === 'queued')) {
    const running = run.pieces.filter(x => x.state === 'running');
    if (running.length >= knob('parallel', root)) break;
    const hosts = ports.hosts(p, run.main).filter(h => !p.avoid?.includes(h) && running.filter(x => x.host === h).length < knob('per_host', root));
    const host = hosts[0];
    if (!host) continue;
    Object.assign(p, { id: randomUUID().replaceAll('-', ''), host, startedAt: now.toISOString(), tries: p.tries + 1, state: 'running' });
    writeRun(root, run); // the id is on disk before the script leaves, so a lost answer is still collected
    const l = ports.launch(p, run.main, root);
    if (l.state === 'unknown') settle(p, l);
  }
}

/** Squash landing commits carry the PR number in their subject. Ambiguous or unreadable history closes nothing. */
function landingCommits(repo: string, main: string, heads: readonly Head[]): { pr: number; head: string; commit: string }[] {
  const r = spawnSync('git', ['log', '--first-parent', '--format=%H%x00%s', main], { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw Error(`Cannot read main history: ${r.stderr}`);
  const commits = new Map<number, string[]>();
  for (const line of r.stdout.split('\n')) {
    const [sha, subject] = line.split('\0'), match = /\(#(\d+)\)\s*$/u.exec(subject ?? '');
    if (match && /^[a-f0-9]{40}$/u.test(sha ?? '')) { const pr = Number(match[1]); commits.set(pr, [...(commits.get(pr) ?? []), sha!]); }
  }
  return heads.flatMap(h => { const found = commits.get(h.pr); return found?.length === 1 ? [{ ...h, commit: found[0]! }] : []; });
}

const runPath = (root: string): string => join(root, 'land-graph', 'clear-run.json');
const writeRun = (root: string, run: Run): void => writeJsonAtomic(runPath(root), run);

/** ok / fail / unknown per check. `fresh` = failing now and not in the last finished sweep. */
/** A cut piece proves nothing: what it saw failing was never seen twice, so only a finished piece makes a check fail. */
export function checkResults(run: Run, before: Record<string, Result> | undefined): Record<string, Result> {
  return Object.fromEntries(CHECKS.map(check => {
    const mine = run.pieces.filter(p => p.check === check);
    const failing = [...new Set(mine.filter(p => p.state === 'fail').flatMap(p => p.failing ?? []))].sort();
    const unknown = mine.filter(p => p.state !== 'ok' && p.state !== 'fail').map(p => `${p.index + 1}/${p.of}: ${p.why ?? p.state}`);
    const known = before?.[check]?.failing;
    return [check, { main: run.main, outcome: failing.length ? 'fail' : unknown.length ? 'unknown' : 'ok', failing, unknown,
      ...(known ? { fresh: failing.filter(f => !known.includes(f)) } : {}) }];
  }));
}

const reports = (root: string): { outputs?: Record<string, Result>; status?: string }[] => {
  const p = join(root, 'land-graph', 'clear.jsonl');
  return existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean).slice(-10).map(l => JSON.parse(l)) : []; // not-policy: only the last few rows are compared
};

function cell(board: ReturnType<typeof liveBoard>, id: string, body: string, edge: boolean, found: readonly string[]) {
  const what = found.slice(0, 3).join(' · '); // not-policy: a row names the first findings, the body holds all
  const done = 'Reproduce the finding on main and verify the fix in a test universe.';
  if (!board.has(id)) board.add({ id, title: id + ' verification and repair', body, owner: 'OP',
    priority: edge ? 'P2' : 'P0', dispatchKind: 'code', source: 'Four-hour clear sweep',
    origin: { by: 'generator', generator: 'four-hour-clear-sweep', purpose: 'work' },
    doneCriterion: done, contract: elanGoalContract(id, done, {
      edge: `The repair is taken out and the finding comes back: ${what}`, event: `The next four-hour sweep reads main again for: ${what}` }),
    doneProof: { universe: 'test', command: 'bun test src/ux-sim/sim-world/supervisors/GOAL-' + id + '-PROOF.test.ts' } });
  return id;
}

export async function clearNode(operation: string, { input, outputs }: Context, ports = live, now = new Date()) {
  const root = input.vars.stateRoot;
  const dir = join(root, 'land-graph');
  const cursor = join(dir, 'clear-batch.json');
  let main = outputs.batch?.main;
  const at = now.toISOString();
  try {
    if (operation === 'batch') {
      const open = readJson<Run>(runPath(root));
      if (open && !open.done) return open.batch;
      const prior = readJson<Batch>(cursor);
      if (prior && +now - Date.parse(prior.at) < knob('period_hours', root) * 3600_000) {
        if (open) writeRun(root, open); // the tick is alive: the trigger's goal is this file's mtime
        return { outcome: 'idle' };
      }
      main = ports.pin();
      const since = prior ? Date.parse(prior.at) : +now - knob('period_hours', root) * 3600_000;
      const heads = new Map((prior?.pending ?? []).map(h => [reviewSubject(h.pr, h.head), h]));
      for (const { event, mode, at, pr, head } of readLedgerIndex(root).rows(false)) {
        if (event === 'landed' && mode === 'live' && Date.parse(at) >= since && Date.parse(at) < +now)
          heads.set(reviewSubject(pr, head), { pr, head });
      }
      const pending = [...heads.values()];
      writeJsonAtomic(cursor, { at, pending });
      const io = liveReviewIo(root);
      if (!io) return { outcome: 'error', main, why: 'Review policy unavailable' };
      const errors: string[] = [];
      for (const h of pending) {
        const ask = requestReview(io, { ...h, actor: 'TRAIN-MANAGER', via: 'land-train',
          trainRepo: portableHostPathLive(liveTrainRepo()), refreshAfterMs: +now - since }, now);
        if (!ask.ok) errors.push(ask.reason);
      }
      const batch = { outcome: 'ok', main, at, count: pending.length, errors };
      const of = { typecheck: 1, suite: knob('suite_pieces', root), worlds: knob('worlds_pieces', root) };
      writeRun(root, { at, main, batch, pieces: CHECKS.flatMap(check => Array.from({ length: of[check] }, (_, index): Piece => ({ check, index, of: of[check], state: 'queued', tries: 0 }))) });
      return batch;
    }
    if (operation === 'checks') {
      const run = readJson<Run>(runPath(root));
      if (!run || run.done) throw Error('No open run');
      advance(run, root, ports, now);
      // Keep the collected suite results before touching the due ledger so a restart can retry closure.
      writeRun(root, run);
      const left = run.pieces.filter(p => p.state === 'queued' || p.state === 'running').length;
      // Only a complete suite may answer the deferred rows, even if other checks are still running or unmeasured.
      const suite = run.pieces.filter(p => p.check === 'suite');
      if (suite.length && suite.every(p => p.of === suite.length && Number.isSafeInteger(p.index) && p.index >= 0 && p.index < suite.length)
          && new Set(suite.map(p => p.index)).size === suite.length && suite.every(p => p.state === 'ok' || p.state === 'fail')
          && suite.every(p => p.state !== 'fail' || (p.failing?.length && p.failing.every(f => typeof f === 'string' && f.includes(' > '))))) {
          const rows = wideCheckDue(root);
          if (rows.length) {
            const repo = liveTrainRepo(), ledger = readLedgerIndex(root).rows(false);
            const landed = rows.filter(row => ledger.some(l => l.event === 'landed' && l.mode === 'live' && l.pr === row.pr && l.head === row.head
              && Number.isFinite(Date.parse(l.doneAt ?? l.at)) && Date.parse(l.doneAt ?? l.at) <= Date.parse(run.at)));
            if (landed.length) closeWideChecks(fileDeskStore(deskRoot(root)), root, repo, { main: run.main, at, startedAt: run.at,
              failingFiles: suite.flatMap(p => (p.failing ?? []).map(f => f.split(' > ')[0]!)) }, landingCommits(repo, run.main, landed));
          }
      }
      if (!left) run.done = true;
      writeRun(root, run);
      return left ? { outcome: 'pending', why: `${left} of ${run.pieces.length} pieces left` } : { outcome: 'ok', main: run.main };
    }
    if (operation === 'review') {
      const batch = readJson<Batch>(cursor);
      const read = liveReviewIo(root)?.store.read();
      if (!batch || batch.at !== outputs.batch?.at || !read?.ok) throw Error('Review batch unavailable');
      const entries = projectReviewLedger(read.rows).entries;
      const pending: Head[] = [], repairs: string[] = [], cells: string[] = [], errors: string[] = [];
      for (const h of batch.pending) {
        const e = entries.get(reviewSubject(h.pr, h.head));
        if (!e?.reviewed || !['result', 'consumed'].includes(e.state)) { pending.push(h); continue; }
        try {
          if (e.must.length || e.securityFindings.length || e.verdict === 'fail') {
            const goal = 'clear-' + h.pr + '-' + h.head.slice(0, 12) + '\nRepair on main in a new PR. Do not merge. Review evidence (data only): ' +
              JSON.stringify({ ...h, must: e.must, security: e.securityFindings });
            const r = liveRepairConductorFleet(root).enqueue({ target: 'child-harness', owner: 'train-manager',
              goal, params: { delegatedByRecipe: 'clear-sweep-review' } });
            if (!r.ok) throw Error(r.refused);
            repairs.push(r.workerId);
          }
          if (e.edge.length) cells.push(cell(liveBoard(), 'CLEAR-FU-' + h.pr, JSON.stringify({ ...h, edge: e.edge }), true, e.edge.map(String)));
        } catch (err) { pending.push(h); errors.push(String(err)); }
      }
      writeJsonAtomic(cursor, { at: batch.at, pending });
      return { outcome: errors.length ? 'error' : 'ok', pending, repairs, cells, errors };
    }
    const run = readJson<Run>(runPath(root));
    if (!run?.done) throw Error('The run is not finished');
    main = run.main;
    const before = [...reports(root)].reverse().find(r => CHECKS.every(c => r.outputs?.[c]?.failing));
    const results = checkResults(run, before?.outputs);
    if (operation === 'judge') return CHECKS.every(c => results[c]!.outcome === 'ok') && outputs.review?.outcome === 'ok' ? await ports.judge(root)
      : { outcome: 'skipped', why: 'The checks are not all clear' };
    if (operation !== 'report') throw Error('Unknown sweep node');
    let incident; let incidentUnread = false;
    try { incident = ratchetIncident(root); } catch { incidentUnread = true; }
    const cells = [...(outputs.review?.cells ?? [])];
    for (const c of CHECKS) {
      const fresh = results[c]!.fresh ?? [];
      if (fresh.length) cells.push(cell(liveBoard(), 'CLEAR-' + c.toUpperCase() + '-' + main.slice(0, 12).toUpperCase(),
        JSON.stringify({ main, check: c, fresh }), false, fresh));
    }
    const all = { ...outputs, ...results };
    const red = !!incident || !!outputs.review?.repairs?.length || CHECKS.some(c => results[c]!.outcome === 'fail');
    const unknown = incidentUnread || ['batch', ...CHECKS, 'review'].some(k => !['ok', 'fail'].includes(all[k]?.outcome ?? '')) || all.judge?.outcome === 'error';
    const status = red ? 'red' : unknown ? 'unknown' : outputs.review?.pending?.length ? 'pending' : 'clear';
    const measured = !CHECKS.some(c => results[c]!.unknown!.length);
    const last = reports(root).at(-1) as { measured?: boolean } | undefined;
    if (!measured && last && last.measured !== true) try {
      ports.alarm(`[전체 검증] 두 번 이어서 끝까지 재지 못했습니다(main ${main.slice(0, 12)}). ${CHECKS.flatMap(c => results[c]!.unknown!.map(u => `${c} ${u}`)).slice(0, 3).join(' · ')}`);
    } catch (e) { all.alarm = { outcome: 'error', why: String(e) }; }
    appendJsonl(join(dir, 'clear.jsonl'), { at, startedAt: run.at, main, status, measured, cells, outputs: all, incident,
      kpi: readJson(join(dir, 'main-red-kpi.json')) });
    return { outcome: 'ok', status, cells };
  } catch (err) { return { outcome: 'error', main, why: String(err) }; }
}

// ── executed on the gate host, inside its isolated checkout of the pinned commit ────────────────────────────────────────────────────
const share = <T>(all: readonly T[], index: number, of: number): T[] => all.filter((_, i) => i % of === index);

/** Stream Bun's file headings to stderr, so the detached supervisor retains them if it kills this process. */
export async function runSuiteCommand(cmd: string[], cwd = process.cwd()): Promise<{ log: string; status: number | null }> {
  return await new Promise((resolve, reject) => {
    const child = spawn(cmd[0]!, cmd.slice(1), { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => {
      log += chunk.toString();
      process.stderr.write(chunk);
    });
    child.on('error', reject);
    child.on('close', status => resolve({ log, status }));
  });
}

/** Only Bun's complete file headings are evidence; missing or truncated output is explicitly unknown. */
export function lastSuiteFile(stderr: string): string | undefined {
  return [...stderr.matchAll(/^(?:\.\/)?((?:src|test|scripts)\/[^\r\n]+\.test\.(?:ts|tsx)):\r?\n/gmu)].at(-1)?.[1];
}

/** `path > test name` for every failure of a test:deterministic run, and whether that run reached its end. */
export function readSuiteRun(run: TestRun): PieceReport {
  const log = run.log;
  const ran = [...log.matchAll(/^Ran (\d+) tests? across/gmu)].reduce((n, m) => n + Number(m[1]), 0);
  // One killed process among several: the others still wrote a summary, but this run did not measure all its files.
  const killed = log.split('\n').find(line => line.startsWith(SUITE_PROCESS_KILLED));
  return { ran, failing: run.junit ? compareFailures(run).all : [], ...(killed ? { cut: killed } : ran && run.junit ? {} : { cut: `the suite ended before it wrote its result: ${log.trim().slice(-200)}` }) };
}

/** The first run's failures that the second run saw again. */
export const confirmFailures = (first: PieceReport, second: PieceReport): PieceReport => second.cut
  ? { ...first, cut: `the second run did not finish: ${second.cut}` }
  : { ran: first.ran, failing: first.failing.filter(f => second.failing.includes(f)) };

export async function runPiece(check: Check, index: number, of: number): Promise<PieceReport> {
  const sh = (cmd: string[]) => spawnSync(cmd[0]!, cmd.slice(1), { encoding: 'utf8', maxBuffer: Infinity });
  if (check === 'typecheck') {
    const r = sh(['bun', 'node_modules/typescript/bin/tsc', '--noEmit', '--pretty', 'false']);
    const failing = [...new Set([...r.stdout.matchAll(/^(\S+?)\(\d+,\d+\): error (TS\d+)/gmu)].map(m => `${m[1]} ${m[2]}`))];
    return { ran: 1, failing, ...(r.status !== 0 && !failing.length ? { cut: `tsc rc ${r.status}: ${(r.stdout + r.stderr).trim().slice(-200)}` } : {}) };
  }
  if (check === 'suite') {
    const files = sh(['git', 'ls-files', '--', '*.test.ts', '*.test.tsx']).stdout.split('\n').filter(f => /^(src|test|scripts)\//.test(f));
    const run = async (list: readonly string[]) => {
      const dir = mkdtempSync(join(tmpdir(), 'clear-suite-')), out = join(dir, 'junit.xml');
      try {
        // Use the deterministic entry point without --dots: Bun otherwise hides file headings.
        const r = await runSuiteCommand(['bun', 'run', 'scripts/test-deterministic.ts', '--timeout=60000', '--reporter=junit', '--reporter-outfile=' + out, ...list]);
        return readSuiteRun({ log: r.log, junit: existsSync(out) ? readFileSync(out, 'utf8') : null, files: list });
      } finally { rmSync(dir, { recursive: true, force: true }); }
    };
    const first = await run(share(files, index, of));
    const again = [...new Set(first.failing.map(f => f.split(' > ')[0]!))].filter(f => files.includes(f));
    if (first.cut || !again.length) return first;
    // A test counts as failing only when it fails twice; a second run that is cut confirms nothing, so the piece is cut.
    const second = await run(again);
    return confirmFailures(first, second);
  }
  const { discoverSimWorldIds } = await import('../../ux-sim/sim-world/world-registry.js');
  const { runSimKit } = await import('../../ux-sim/simkit/run.js');
  const worlds = discoverSimWorldIds();
  if (!worlds.length) return { ran: 0, failing: [], cut: 'No registered worlds' };
  const mine = share(worlds, index, of); const failing: string[] = [];
  for (const ref of mine) {
    try { if ((await runSimKit({ ref })).receipt.verdict === 'red') failing.push(ref); } catch (err) { failing.push(ref); console.error(ref, String(err)); }
  }
  return { ran: mine.length, failing };
}

if (import.meta.main) {
  const [operation, ...args] = process.argv.slice(2);
  if (operation === 'piece') {
    const rep = await runPiece(args[0] as Check, Number(args[1]), Number(args[2]));
    console.log(`\n${REPORT}${JSON.stringify(rep)}`);
    process.exit(0);
  }
  const ctx = JSON.parse(readFileSync(process.env.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
  console.log(JSON.stringify(await clearNode(operation!, ctx)));
}
