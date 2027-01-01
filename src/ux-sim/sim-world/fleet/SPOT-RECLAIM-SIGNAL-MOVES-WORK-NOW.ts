// Done-when: A server that is being taken back starts nothing new, its body stops and says so in its last copy, and the goal goes on once on another server while the first still runs.
// Done-when: E1 no signal: it goes on from the copy of the last minute · E2 gone while the last copy is written: from the copy before it · E3 the signal twice: one move.
// Done-when: E4 no free server: the goal waits first in line with its copy · E5 no word that the body stopped and the server answers: it is not moved · E6 the second server goes too: from its copy, not the first one.
// Done-when: What cannot be read is not a stop · a result of a batch whose folder is still in use moves nothing · a copy begun before the stop never replaces the last one.
// Done-when: Two servers at one moment are two of the hour · a late result of the first body is not a second result of the goal.
// Done-when: A notice after the end of a window is heard by that window, because the next listener is not there yet, and the two of them move the work once.
// Done-when: A round that holds the ledger for minutes does not delay the move: the goal starts elsewhere meanwhile, and when that round writes the ledger it read before, the goal stays with its new body and gets no third one. A goal that another run holds is started by neither.
// Done-when: A listener takes over only when its own connections are open.
// Done-when: A run that dies right after it started the new body leaves that body in the ledger, and nobody starts a second one.
// Done-when: E7 GCP and Azure say it 30 seconds before · U1 a made-up answer at the cloud's own address leaves heard, stopped, handed and started in the ledger, in that order.
//
// The loop, the ledger, the placement, the notice watch of the server (its cloud answers through a made-up curl), the copy scripts and every git
// repository are real; the capsule cases run the real capsule, which hears the notice and writes its last copy itself. Servers are folders, and a
// mission is a file it writes. The seconds of a real cloud are not measured here.
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeCheckpoint, nodeHarvest, nodePlace, readCheckpointState, readLedger, saveLedger, type BatchRow, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionParkScript, missionStopScript, tellServerScript } from '../../../kit/fleet-conductor/mission-copy-script.js';
import { parseCopyLines } from '../../../kit/fleet-conductor/mission-copy.js';
import { liveFetchCheckpoints, liveFetchCheckpointsAsync, liveSeedResume } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { mayMove, LISTENER_FILE, MOVE_FILE, moveLoop, noteCopies, type SpotNotice } from '../../../kit/fleet-conductor/spot-move.js';
import { parkServer, type ParkResult } from '../../../kit/fleet-conductor/park-server.js';
import { loadCellBusyPolicy } from '../../../kit/cell-busy/index.js';
import { AgentRegistry } from '../../../agent/registry.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { bodyStopped, hearHere, liveCapsuleSnapshot, loadSpotCheckpointPolicy, parseCheckpointMessage, quietCheckouts, readNoticeFile, spotCheckpointPolicyPath, STOPPED, type SpotCheckpointPolicy } from '../../../worker/spot-checkpoint.js';
import { acceptSpotSignal, spotDrain } from '../../../worker/spot-park.js';
import type { SimWorldScenario } from '../types.js';
import { ownBrain } from './GOAL-ENDLESS-BODY-STOPS-PROOF.js';
import { withOwnProcesses } from './own-processes.js';
import { git, rig } from './spot-edge-conductor.js';
import { makeWorld } from './spot-work-checkpoint.js';

const REPO = join(import.meta.dir, '../../../..'), CELL = 'WORK-CELL', OTHER = 'OTHER-CELL', A = 'spot-one', B = 'spot-two', C = 'hand-three';
export interface Case { readonly parks?: 'now' | 'silent' | 'again'; readonly handover?: boolean; readonly cloud?: 'gcp' | 'azure' | 'drill' | 'none'; readonly capsule?: boolean; readonly refuses?: boolean; readonly dies?: 'before the stop' | 'in the last copy'; readonly twice?: boolean; readonly full?: boolean; readonly again?: boolean; readonly tool?: boolean; readonly unread?: boolean; readonly pair?: boolean; readonly both?: boolean; readonly round?: boolean; readonly runDies?: boolean }
interface Server { readonly name: string; readonly repo: string; readonly home: string; alive: boolean; runs: boolean; capsule: boolean }
const wait = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

/** The server's own watch, with a cloud that answers at its own address. */
async function cloudSays(s: Server, cloud: 'gcp' | 'azure' | 'drill'): Promise<void> {
  const watch = join(REPO, 'scripts/res/spot-notice-watch.sh'), bin = join(s.home, 'bin'), file = join(s.home, '.elanous/spot/notice.json');
  // `date -d` of the Azure branch is GNU only; on a Mac the drill door stands in for it
  if (cloud === 'drill' || (cloud === 'azure' && process.platform === 'darwin')) { execFileSync('bash', [watch, s.name, 'aws', '--simulate'], { env: { ...process.env, HOME: s.home } }); return; }
  mkdirSync(bin, { recursive: true });
  const event = JSON.stringify({ Events: [{ EventType: 'Preempt', NotBefore: new Date(Date.now() + 30_000).toUTCString() }] });
  writeFileSync(join(bin, 'curl'), `#!/bin/bash\ncase "$*" in *metadata.google.internal*instance/preempted*) echo TRUE;; *169.254.169.254/metadata/scheduledevents*) echo '${event}';; *) exit 22;; esac\n`, { mode: 0o755 });
  const p = spawn('bash', [watch, s.name, cloud, 'live', '0.1'], { stdio: 'ignore', env: { ...process.env, HOME: s.home, PATH: `${bin}:${process.env.PATH}` } });
  try { for (let i = 0; i < 100 && !existsSync(file); i++) await wait(50); } finally { p.kill('SIGKILL'); }
}

/** One goal in the real code capsule on this server: it hears the notice, stops its body and writes the last copy by itself. */
function realCapsule(root: string, repo: string, policy: SpotCheckpointPolicy) {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  const store = new WorkerRegistryStore(':memory:'), body = { folder: '', ended: false, text: '' };
  const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), given => { body.folder = given.cwd;
    return { definition: { name: CELL, tools: [], systemPrompt: 'Make.', omitInheritedContext: true }, tools: [], provider: { ...testFakeLlmProvider, async *streamChat(...args: Parameters<NonNullable<typeof testFakeLlmProvider.streamChat>>) {
      while (!args[1]?.signal?.aborted) await wait(10);   // it works until it is stopped
      yield* []; throw new Error('aborted');
    } } };
  }, { ...realChildHarnessHost, git: (cwd, args) => git(cwd, [...args]), prExists: () => true }, { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, salvagePushPolicy: null, spotCheckpointPolicy: policy }, { read: () => undefined });
  const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'checkpoint', repo }), universe: 'sim', stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
  const result = runFleetBatch({ goals: [{ id: CELL, goal: 'Make the part.', isolationTags: ['verb:make'], files: ['README.md'] }], leaving: () => readNoticeFile(policy.capsule.interruption) !== null, kind: 'subagent', params: { repo, workdir },
    owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }), host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 }, policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => wait(1) })
    .then(r => { body.text = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: r.envelopes }); }, e => { body.text = String(e); })
    .finally(() => { body.ended = true; hearHere(null); store.close(); setTestStateRoot(previous ?? null); });
  return { body, result };
}

/** The capsule brings its own brain, also inside a run that gives every body the common fake one. */
export const run = (root: string, c: Case): ReturnType<typeof runCase> => ownBrain(() => runCase(root, c));
async function runCase(root: string, c: Case) {
  mkdirSync(root, { recursive: true });
  const w = makeWorld(root), policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(REPO)), third = join(root, 'third-fleet-repo');
  git(root, ['clone', '-q', w.origin, third]);
  const server = (name: string, from: string): Server => { const repo = join(root, `${name}-mission`, 'tree'); mkdirSync(join(repo, '..')); renameSync(from, repo); const home = join(root, `${name}-home`); mkdirSync(join(home, '.elanous/spot'), { recursive: true }); return { name, repo, home, alive: true, runs: false, capsule: true }; };
  const servers = Object.fromEntries([server(A, w.spot), server(B, w.next), server(C, third)].map(s => [s.name, s])), first = servers[A]!;
  const io = { policy, storeAbs: join(root, 'store'), objectsFromAbs: w.hq, remoteRepo: '', url: (h: string) => servers[h]!.repo };
  const watchOf = (s: Server) => ({ ...policy.capsule.interruption, noticeFile: join(s.home, '.elanous/spot/notice.json') });
  const real = c.capsule && !c.refuses ? realCapsule(root, first.repo, { ...policy, capsule: { ...policy.capsule, everyMin: 0.005, interruption: { ...watchOf(first), pollS: 0.02, quietSec: 5, tokenUrl: 'http://127.0.0.1:9/' } } }) : null;
  for (let i = 0; real && !real.body.folder && i < 1000; i++) await wait(10);
  const tool = c.tool ? spawn('sleep', ['60'], { cwd: real?.body.folder ?? first.repo, detached: true, stdio: 'ignore' }) : null; // of the body, and it outlives it
  const blind = join(root, 'blind'); mkdirSync(blind); for (const x of ['ls', 'lsof']) writeFileSync(join(blind, x), '#!/bin/bash\nexit 1\n', { mode: 0o755 });
  let doubles = 0, stopped = 0, between = false;
  const copy = (s: Server, goal: string, how: boolean): string => execFileSync('bash', ['-c', missionParkScript(goal, policy, how)], { cwd: s.repo, encoding: 'utf8', env: { ...process.env, TMPDIR: root } });
  const capsuleCopy = (s: Server, reason: string, force: boolean): void => {
    const snap = liveCapsuleSnapshot({ goalId: CELL, baseSha: git(s.repo, ['merge-base', 'HEAD', 'origin/main']).trim(), refPrefix: policy.capsule.refPrefix, neverCopy: policy.capsule.neverCopy, checkout: () => s.repo });
    snap.snapshot(reason, force); snap.dispose();
  };
  const fetched = async (s: Server) => { const got = s.alive ? await liveFetchCheckpointsAsync(s.name, io) : { ok: false as const }; return got.ok ? got.refs : null; };
  const end = (s: Server): boolean => { if (!s.alive || c.refuses) return false; stopped += Number(s.runs); s.runs = false; return true; };
  let atStart: string[] | undefined, linesFirst: boolean | undefined;
  const r = rig(join(root, 'fleet'), CELL, h => h !== C && !(c.parks && h === A), {
    drain: h => spotDrain(root, h), goingAway: h => spotDrain(root, h)?.signal === 'interrupt',
    noticeLine: async h => { linesFirst ??= !existsSync(join(r.dir, LISTENER_FILE)); for (let i = 0; i < 10; i++) { const n = servers[h]!.alive && readNoticeFile(watchOf(servers[h]!)); if (n) return JSON.parse(readFileSync(watchOf(servers[h]!).noticeFile, 'utf8')) as SpotNotice; await wait(30); } return null; },
    noteNotice: (h, n) => acceptSpotSignal(root, h, 'interrupt', n.goneBy, Date.parse(n.noticeAt), () => {}, () => {}),
    tellServer: async (h, notice) => !(c.parks === 'silent') && spawnSync('bash', ['-c', tellServerScript(`'${watchOf(servers[h]!).noticeFile}'`, notice)]).status === 0,
    stopAndSave: async (h, missions) => {
      const s = servers[h]!;
      if (c.dies === 'before the stop' && h === A) s.alive = false;
      if (s.capsule && s.alive && s.runs && readNoticeFile(watchOf(s))) { // the capsule hears it itself
        if (c.refuses) capsuleCopy(s, 'interruption-notice action=terminate', true);
        else if (real && s === first) { await real.result; end(s); }
        else { end(s); capsuleCopy(s, `${STOPPED} action=terminate`, true); }   // the second server's body
      }
      for (const m of missions) if (end(s)) {
        if (c.dies) { s.alive = false; writeFileSync(join(s.repo, '.git/objects/half'), 'half a copy'); } else execFileSync('bash', ['-c', missionStopScript(join(s.repo, '..'), 'true', m.goal, { ...policy, capsule: { ...policy.capsule, interruption: { ...policy.capsule.interruption, quietSec: 1 } } })], { cwd: '/', stdio: 'ignore', env: { ...process.env, TMPDIR: root, ...(c.unread ? { PATH: `${blind}:${process.env.PATH}` } : {}) } });
      }
      const refs = await fetched(s);
      return refs && { refs };
    },
    saveNow: async (h, missions) => {
      const s = servers[h]!;
      if (!s.alive || between) return null;
      if (s.capsule && s.runs && !real) capsuleCopy(s, 'interval', false);
      const copies = missions.flatMap(m => parseCopyLines(copy(s, m.goal, false))), refs = await fetched(s);
      return refs && { refs, copies };
    },
    fetchCheckpoints: h => servers[h]!.alive ? liveFetchCheckpoints(h, io) : { ok: false, detail: 'timed out' },
    seedResume: (h, ck) => liveSeedResume(h, ck, io),
    cancelMission: h => end(servers[h]!) && !c.tool && !c.unread, machineEnded: h => c.cloud === 'none' && !servers[h]!.alive,
    readMission: (h, _b, id) => servers[h]!.alive ? { status: 'running', id } : { unreachable: 'timed out' },
    readBatch: h => !servers[h]!.alive ? { unreachable: 'timed out' } : real?.body.ended && h === A ? real.body.text : null,
    quietBatch: h => !c.pair && spawnSync('bash', ['-c', quietCheckouts(servers[h]!.repo)], { cwd: '/' }).status === 0,
    launch: (h, batch, goals) => {
      if (goals.some(g => g.id === CELL)) {
        doubles += Object.values(servers).filter(s => s.alive && s.runs && !(c.both && s.name === B)).length;
        const s = servers[h]!; s.runs = true;
        const base = goals.find(g => g.id === CELL)!.base; if (base) git(s.repo, ['checkout', '-q', base]);
      }
      if (c.runDies && goals.some(g => g.id === CELL)) atStart ??= [readFileSync(join(r.dir, 'moved', `${CELL}@b1.json`), 'utf8'), readFileSync(join(r.dir, 'ledger.json'), 'utf8')];
      r.launches.push({ host: h, batch, goals });
      return { ok: true, detail: 'launched' };
    },
  } as Partial<ConductorPorts>, policy);
  let n = 0, parked: ParkResult | undefined;
  const deps = (): ConductorDeps => ({ ...r.d(new Date()), runId: `move-${n}`, cellBusy: loadCellBusyPolicy() });
  const l = readLedger(deps()), at = new Date(Date.now() - 1000).toISOString();
  l.goals[OTHER] = { ...l.goals[CELL]!, id: OTHER, title: OTHER, at: '2026-01-01T00:00:00Z' };
  Object.assign(l.goals[CELL]!, { status: 'placed', host: A, batch: 'b1' });
  l.batches.b1 = { id: 'b1', host: A, at, goals: [CELL], state: 'placed', executionPath: c.capsule ? 'capsule' : 'mission', missionId: 'm1' } as unknown as BatchRow;
  if (c.pair) Object.assign(l.goals[OTHER]!, { status: 'placed', host: A, batch: 'b1' }), Object.assign(l.batches.b1!, { goals: [CELL, OTHER] });   // the other goal of the batch says nothing
  if (c.both) { Object.assign(l.goals[OTHER]!, { status: 'placed', host: B, batch: 'b2' }); l.batches.b2 = { ...l.batches.b1!, id: 'b2', host: B, goals: [OTHER], missionId: 'm2' }; servers[B]!.runs = true; }
  writeFileSync(join(r.dir, 'ledger.json'), JSON.stringify(l));
  first.runs = true; first.capsule = c.capsule === true;
  r.hosts = c.full ? [A] : c.both ? [A, B, C] : [A, B];
  // 출처: fleet-conductor.yaml move, with its seconds made short
  const shipped = deps().policy.move, p = { ...shipped, loopSec: 1, saveSec: 0.3, retrySec: 0.05, afterSec: 1 };
  const work = (s: Server, file: string) => writeFileSync(join(real && s === first ? real.body.folder : s.repo, file), `${file} on ${s.name}`);
  const loop = async (during?: () => Promise<void> | void): Promise<void> => { n++; const running = moveLoop(deps, p); await during?.(); const out = await running; if (out.lastError) throw Error(String(out.lastError)); };
  const early = (s: Server): Promise<void> => { const f = watchOf(s).noticeFile, v = JSON.parse(readFileSync(f, 'utf8')) as SpotNotice; writeFileSync(f, JSON.stringify({ ...v, goneBy: new Date(Date.now() + 300).toISOString() })); return Promise.resolve(); };
  work(first, 'minute-1');
  if (!c.parks) await loop();   // nothing is wrong: the copy of the minute
  if (!c.parks && !linesFirst) throw Error('the listener before this one ended while no connection of this one was open');
  work(first, 'minute-2');
  // a round of another process has the turn, and the whole ledger in its memory
  let begun = -1, heldUntil: ReturnType<typeof setTimeout> | undefined;
  const round = c.round ? spawn('sleep', ['120'], { stdio: 'ignore' }) : null, itsLedger = readLedger(deps());
  if (round) writeFileSync(join(r.dir, 'conductor.turn'), JSON.stringify({ run: 'round', pid: round.pid, at: new Date().toISOString() }));
  if (round) { // another run is giving the goal its next body at this moment: neither a round nor the move starts one beside it
    const held = join(r.dir, 'moved', `${CELL}@b1.json`), its = { ...deps(), runId: 'round', only: new Set([CELL]) }, free = structuredClone(itsLedger);
    mkdirSync(join(r.dir, 'moved'), { recursive: true });
    writeFileSync(held, JSON.stringify({ goal: CELL, from: 'b1', host: C, run: 'third', pid: round.pid, at: new Date().toISOString() }));
    Object.assign(free.goals[CELL]!, { status: 'verified', cls: 'infra' }); saveLedger(its, free); nodePlace(its); saveLedger(its, structuredClone(itsLedger));
    if (r.launches.length) throw Error('a round started a goal that another run holds');
    heldUntil = setTimeout(() => { begun = r.launches.length; rmSync(held, { force: true }); }, 5000);
  }
  between = !!c.dies;   // no copy of the minute falls between this work and the end
  if (c.cloud === 'none') { // it is gone, and the cloud says so when HQ asks
    first.alive = false; first.runs = false;
    acceptSpotSignal(root, A, 'interrupt', new Date().toISOString(), Date.now(), () => {}, () => {});
  } else if (c.parks) {
    // HQ copies a file to the server meanwhile: that process never shows its folder on Linux
    const copies = ['/usr/lib/openssh/sftp-server', '/usr/libexec/openssh/sftp-server'].find(existsSync), copier = copies ? spawn(copies, [], { cwd: '/', stdio: ['pipe', 'ignore', 'ignore'] }) : null;
    const go = () => parkServer(deps, root, p, A, 'sim', c.tool ? 0.02 : 1), told = go();
    const beside = await go(); if (beside.outcome !== 'refused') throw Error(`a second command parked it too: ${beside.outcome}`);
    parked = await told.finally(() => copier?.kill('SIGKILL'));
    if (c.parks === 'again') { const next = await go(); if (next.outcome !== 'parked' || next.bodies.length) throw Error(`the second time: ${JSON.stringify(next)}`); }
    if (existsSync(watchOf(first).noticeFile)) throw Error('the word stayed on the server');
    const expectedSignal = parked.outcome === 'parked' ? 'park' : 'interrupt';
    if (spotDrain(root, A)?.signal !== expectedSignal) throw Error(`the server has the wrong drain state: ${JSON.stringify(spotDrain(root, A))}`);
  } else { await cloudSays(first, c.cloud ?? 'drill'); if (c.refuses) { // the other pass over the ledger hears it too, before its time is over
    deps().ports.noteNotice!(A, { noticeAt: new Date().toISOString(), goneBy: new Date(Date.now() + 2000).toISOString() });
    await deps().ports.stopAndSave!(A, []); nodeCheckpoint(deps(), A, true);
    if (readLedger(deps()).goals[CELL]!.status !== 'placed') throw Error('moved without the word of a stop');
  }
  if (c.both) await cloudSays(servers[B]!, 'drill');
  if (c.refuses || c.dies || c.tool || c.unread || c.pair || c.both) { await early(first); if (c.both) await early(servers[B]!); } }
  if (c.handover) { // the notice comes after the end of the window, and the next listener starts while the first one moves the work
    const other = spawn('sleep', ['60'], { stdio: 'ignore' }), many = { ...p, perHour: [0] };
    let second: Promise<unknown> | undefined;
    rmSync(watchOf(first).noticeFile); n++;
    const begun = moveLoop(deps, { ...many, handoverSec: 5 }, () => { second = (async () => {
      for (let i = 0; spotDrain(root, A)?.signal !== 'interrupt'; i++) { if (i > 150) throw Error('nobody heard the notice between two windows'); await wait(20); }
      await moveLoop(deps, many, undefined, other.pid);
    })(); second.catch(() => {}); });
    await wait(1200); await cloudSays(first, 'drill'); await begun; await second; other.kill('SIGKILL');
    const began = readFileSync(join(r.dir, 'events.jsonl'), 'utf8').split('"step":"heard"').length - 1;
    if (began !== 1) throw Error(`${began} listeners moved the same work`);
  } else if (!c.parks) await loop();
  tool?.kill('SIGKILL');
  if (round) { // it only now writes what it has: once as it read it, once with the goal set free, as after a body that ended with its server
    const its = { ...deps(), runId: 'round' }, moved = r.launches.length;
    clearTimeout(heldUntil); if (begun !== 0) throw Error(`the move started ${begun} bodies of a goal that another run holds`);
    if (moved !== 1) throw Error(`${moved} new bodies while a round had the turn`);
    for (const free of [false, true]) {
      if (free) Object.assign(itsLedger.goals[CELL]!, { status: 'verified', cls: 'infra', batch: 'b1' });
      saveLedger(its, structuredClone(itsLedger));
      const g = readLedger(its).goals[CELL]!; if (g.status !== 'placed' || g.host !== B || readLedger(its).batches.b1?.state !== 'lost') throw Error(`the round wrote over the move: ${JSON.stringify(g).slice(0, 200)}`);
      nodePlace(its);
    }
    round.kill('SIGKILL'); rmSync(join(r.dir, 'conductor.turn'), { force: true });
  }
  if (atStart) { // what is on the disk when the run dies right after the start: no other run starts a second body, and the ledger learns of the first
    const launched = r.launches.length, held = join(r.dir, 'moved', `${CELL}@b1.json`), [record, ledger] = atStart;
    for (const ago of [0, 180_000]) for (const free of [false, true]) {   // 출처: at once, and one minute past the two that a start may take
      writeFileSync(join(r.dir, 'ledger.json'), ledger!); writeFileSync(held, JSON.stringify({ ...JSON.parse(record!), pid: 2 ** 30, at: new Date(Date.now() - ago).toISOString() }));   // 출처: a process number nobody has
      const d = { ...deps(), runId: 'next', only: new Set([CELL]) }, was = readLedger(d);
      if (free && !ago) Object.assign(was.goals[CELL]!, { status: 'verified', cls: 'infra' });
      saveLedger(d, was); nodePlace(d);
      const now = readLedger(d), g = now.goals[CELL]!;
      if (r.launches.length !== launched) throw Error(`a second body after ${ago} ms`);
      if (ago && (g.status !== 'placed' || g.host !== B || !now.batches[g.batch!])) throw Error(`the ledger does not know the new body: ${JSON.stringify(g).slice(0, 200)}`);
    }
  }
  if (c.twice) { await cloudSays(first, 'drill'); await loop(); }
  if (c.pair) { // the first server's batch result is read after the move, and it names a PR of the goal that moved
    const text = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: CELL, state: 'done', summary: 'CHILD_RESULT done https://github.com/o/r/pull/7' }] }), d = deps();
    nodeHarvest({ ...d, ports: { ...d.ports, drain: () => null, goingAway: () => false, readBatch: () => text } }); await nodeShipRound({ ...d, ports: { ...d.ports, drain: () => null, goingAway: () => false, readBatch: () => text } });
    const g = readLedger(deps()).goals[CELL]!; if (g.status !== 'verified' || g.pr) throw Error(`a late result of the first body was taken: ${g.status} ${g.pr}`);
  }
  if (c.full) { const waits = r.launches.length === 0 && readLedger(deps()).goals[CELL]!.status === 'verified'; r.hosts = [A, C]; n++; nodePlace(deps()); if (!waits || r.launches[0]?.goals[0]?.id !== CELL) throw Error('the goal did not wait first in line'); }
  if (c.again) { work(servers[B]!, 'minute-3'); r.hosts = [A, B, C]; await cloudSays(servers[B]!, 'drill'); await loop(); }
  const mine = r.launches.filter(x => x.goals.some(g => g.id === CELL)), last = mine.at(-1), base = last?.goals.find(g => g.id === CELL)?.base ?? '';
  const events = readFileSync(join(r.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as { kind: string; step?: string; sec?: number; reason?: string });
  const steps = events.flatMap(e => e.kind === 'spot-move' && e.step !== 'done' ? [e.step!] : e.kind === 'checkpoint-notice' && e.reason?.startsWith(STOPPED) ? ['stopped'] : e.kind === 'reclaimed-goes-on' ? ['started'] : []);
  return { to: mine.map(x => x.host), files: /^[0-9a-f]{40}$/u.test(base) ? git(servers[last!.host]!.repo, ['ls-tree', '--name-only', base]).split('\n').filter(f => f.startsWith('minute')) : [],
    doubles, stopped, steps: [...new Set(steps)], ...(parked ? { parked: { outcome: parked.outcome, ...(parked.why ? { why: parked.why } : {}), placed: parked.placed, waiting: parked.waiting, stay: parked.stay }, attempts: readLedger(deps()).goals[CELL]!.attempts } : {}), moved: (({ step, moves }) => ({ step, of: moves.length }))(c.parks ? { step: 0, moves: [] } : JSON.parse(readFileSync(join(r.dir, MOVE_FILE), 'utf8')) as { step: number; moves: unknown[] }), quick: events.filter(e => e.kind === 'reclaimed-goes-on').every(e => (e.sec ?? 999) <= 120), saveSec: shipped.saveSec };
}

const all = ['minute-1', 'minute-2'], base = { to: [B], files: all, doubles: 0, stopped: 1, steps: ['heard', 'stopped', 'handed', 'started'], moved: { step: 1, of: 1 }, quick: true, saveSec: 60 };
const STAYS = { to: [], files: [], moved: { step: 0, of: 0 }, steps: ['heard', 'handed'] };
const HELD: Partial<typeof base> = { steps: ['heard', 'stopped', 'ledger-busy', 'handed', 'started'] };   // first another run held the goal
const CASES: Record<string, readonly [Case, Partial<typeof base>]> = {
  'C1 a mission, the signal of the drill': [{}, {}],
  'C1 a capsule batch': [{ capsule: true }, {}],
  'E1 gone without a signal': [{ cloud: 'none' }, { files: ['minute-1'], stopped: 0, steps: ['heard', 'handed', 'started'] }],
  'E2 gone while the last copy is written': [{ dies: 'in the last copy' }, { files: ['minute-1'], steps: ['heard', 'handed', 'started'] }],
  'E3 the signal twice': [{ twice: true }, {}],
  'a window ends, and the next listener is not there yet': [{ handover: true }, { moved: { step: 0, of: 1 } }],
  'E4 no free server': [{ full: true }, { to: [C], moved: { step: 0, of: 1 } }],
  'E5 no word of a stop, and the server answers': [{ refuses: true }, { ...STAYS, stopped: 0 }],
  'E5 a capsule that did not say it stopped': [{ refuses: true, capsule: true }, { ...STAYS, stopped: 0 }],
  'E5 the body stopped, and a tool it started still works': [{ tool: true }, STAYS],
  'E5 a capsule wrote its result, and its tool still works': [{ capsule: true, tool: true }, STAYS],
  'E5 who works in the folder cannot be read': [{ unread: true }, STAYS],
  'one of two goals moved, and the first server answers late': [{ capsule: true, pair: true, full: true }, { to: [C], moved: { step: 0, of: 1 } }],
  'a round has the ledger all the time: a mission': [{ round: true }, HELD],
  'a round has the ledger all the time: a capsule': [{ round: true, capsule: true }, HELD],
  'the run dies right after the start: a mission': [{ runDies: true }, {}],
  'the run dies right after the start: a capsule': [{ runDies: true, capsule: true }, {}],
  'two servers at the same moment: one of them in the first hour': [{ both: true }, { to: [C] }],
  'E6 the second server is taken back too': [{ again: true }, { to: [B, C], files: [...all, 'minute-3'], stopped: 2, moved: { step: 2, of: 2 } }],
  'E7 GCP says it 30 seconds before': [{ cloud: 'gcp' }, {}],
  'E7 Azure says it 30 seconds before': [{ cloud: 'azure' }, {}],
  'E7 GCP, and HQ was too late': [{ cloud: 'gcp', dies: 'before the stop' }, { files: ['minute-1'], stopped: 0, steps: ['heard', 'handed', 'started'] }],
};

/** A copy of the minute that began before the stop, held right before it writes: the copy after the stop stays the last one, on the server and at HQ. */
async function lastCopy(root: string): Promise<unknown> {
  mkdirSync(root, { recursive: true });
  const w = makeWorld(root), policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(REPO)), tree = join(root, 'tree'), bin = join(root, 'bin'), ref = `${policy.capsule.refPrefix}${CELL}`;
  mkdirSync(bin); renameSync(w.spot, tree); writeFileSync(join(tree, 'minute-1'), 'x');
  writeFileSync(join(bin, 'git'), `#!/bin/bash\nif [ "$1" = update-ref ] && [ "$2" = ${ref} ]; then touch ${root}/held; while [ ! -e ${root}/go ]; do sleep 0.02; done; fi\nPATH=\${PATH#*:} exec git "$@"\n`, { mode: 0o755 });
  const interval = (path = ''): Promise<unknown> => new Promise(done => spawn('bash', ['-c', missionParkScript(CELL, policy, false)], { cwd: tree, stdio: 'ignore', env: { ...process.env, TMPDIR: root, PATH: `${path}${process.env.PATH}` } }).on('close', done));
  const minute = interval(`${bin}:`); for (let i = 0; i < 500 && !existsSync(join(root, 'held')); i++) await wait(20);
  writeFileSync(join(tree, 'minute-2'), 'x');
  execFileSync('bash', ['-c', missionParkScript(CELL, policy, 'stopped')], { cwd: tree, stdio: 'ignore', env: { ...process.env, TMPDIR: root } });
  const said = () => [bodyStopped(parseCheckpointMessage(git(tree, ['log', '-1', '--format=%B', ref])).reason), git(tree, ['ls-tree', '--name-only', ref]).includes('minute-2')], head = git(tree, ['rev-parse', ref]).trim();
  writeFileSync(join(root, 'go'), ''); await minute; const held = said(); writeFileSync(join(tree, 'minute-3'), 'x'); await interval();
  const r = rig(join(root, 'fleet'), CELL, () => true, {}, policy), d = { ...r.d(new Date()), runId: 'last' }, l = readLedger(d), row = (h: string, reason: string) => ({ goal: CELL, head: h, reason } as unknown as Parameters<typeof noteCopies>[2][number]);
  Object.assign(l.goals[CELL]!, { status: 'placed', host: A, batch: 'b1' }); l.batches.b1 = { id: 'b1', host: A, at: new Date(Date.now() - 1000).toISOString(), goals: [CELL], state: 'placed' } as unknown as BatchRow; writeFileSync(join(r.dir, 'ledger.json'), JSON.stringify(l));
  noteCopies(d, A, [row(head, 'interruption-notice stopped mission')], new Date()); noteCopies(d, A, [row('0'.repeat(40), 'interval mission')], new Date());
  return [held, said(), readCheckpointState(d).goals[CELL]?.head === head];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-RECLAIM-SIGNAL-MOVES-WORK-NOW', title: 'The work of a server that is taken back goes on elsewhere at once, and only once',
  run: ctx => withOwnProcesses(ctx, import.meta.path, async () => {
    const wrong: unknown[] = [];
    for (const [i, [name, [c, want]]] of Object.entries(CASES).entries()) {
      const got = await run(join(ctx.universeRoot, `move-${i}`), c).catch(e => ({ error: String(e) })), full = { ...base, ...want };
      ctx.recorder.event('spot-move', { name, got });
      if (JSON.stringify(got) !== JSON.stringify(full)) wrong.push({ name, got, want: full });
    }
    const last = await lastCopy(join(ctx.universeRoot, 'last-copy')).catch(e => String(e));
    if (JSON.stringify(last) !== '[[true,true],[true,true],true]') wrong.push({ name: 'a copy begun before the stop ends after it', got: last });
    const p = { loopSec: 1, handoverSec: 1, saveSec: 1, retrySec: 1, afterSec: 1, turnSec: 1, lineSec: 1, silentSec: 120, relaySec: 3, restart: 0, perHour: [1, 3, 0], goodToWiden: 1 }, now = Date.now(), moved = (k: number) => Array.from({ length: k }, () => ({ at: new Date(now).toISOString(), host: A, goals: 1, sec: 1 }));
    const may = [[0, 0], [0, 1], [1, 2], [1, 3], [2, 50]].map(([step, k]) => mayMove({ restart: 0, step: step!, moves: moved(k!) }, p, now));
    if (JSON.stringify([...may, mayMove({ restart: 0, step: 0, moves: moved(1).map(m => ({ ...m, failed: 'x' })) }, p, now)]) !== '[true,false,true,false,true,true]') wrong.push({ name: 'one server first, then three, then all', got: may });
    return wrong.length ? { ok: false as const, reason: 'the work of a leaving server', diff: JSON.stringify(wrong) } : { ok: true as const };
  }),
}];
