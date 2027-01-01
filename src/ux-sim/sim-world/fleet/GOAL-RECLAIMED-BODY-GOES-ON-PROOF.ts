// Done-when: A mission on a server that can be taken back is copied to HQ while it works, so a server that vanishes without a notice costs minutes of work.
// Done-when: The goal goes on once, on another server, from that copy; it waits while the first server still answers, and starts over when there is no copy.
// Done-when: The loop that looks at the servers asks the cloud each minute, and the pass that hears of the end starts the goal elsewhere and tells the seconds.
// Done-when: A login file or a file with a key in it never travels, also from an earlier commit; it is named, and the rest goes.
// Done-when: Over the size limit build output and large files stay, named with their size, and the source goes when it fits; what came from main does not count.
// Done-when: Copying starts on one server, goes to three and then to all when the copies were quick and small, and stops itself past a limit until a person restarts it.
// Done-when: The copy of an earlier try is not taken for the work of this one, and a goal whose pull request is open is not started again.
//
// The pull and resume-elsewhere nodes, the placement, the notice file, the snapshot script and every git repository are real; the servers and
// the clock are synthetic.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { copyHosts, noteCopy, parseCopyLines, parseLeftFiles } from '../../../kit/fleet-conductor/mission-copy.js';
import { missionParkScript } from '../../../kit/fleet-conductor/mission-copy-script.js';
import { liveDeps, loadFleetConductorPolicy, nodeHarvest, nodePull, nodeResumeElsewhere, readCheckpointState, readLedger, type BatchRow, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { askLeaving, refillLoop } from '../../../kit/fleet-conductor/refill.js';
import { loadCellBusyPolicy } from '../../../kit/cell-busy/index.js';
import { emptyCheckpointState, liveFetchCheckpoints, liveSeedResume } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { liveCapsuleSnapshot, loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import { acceptSpotSignal, spotDrain } from '../../../worker/spot-park.js';
import type { SimWorldScenario } from '../types.js';
import type { LeavingIo } from '../../../res-graphs/spot-leaving-ask.js';
import { DEFAULT_SPOT_ACTUATOR, writeGoingAway } from '../../../res-graphs/spot-workers.js';
import { git, rig } from './spot-edge-conductor.js';
import { makeWorld } from './spot-work-checkpoint.js';

const DONE = 'DONE-CELL', CELL = 'WORK-CELL', FROM = 'spot-one', TO = 'hand-two', T0 = Date.parse('2026-12-22T00:00:00Z');
const LOGINS = ['.claude/settings.json', '.codex/config.toml', '.config/gh/hosts.yml', '.gnupg/ring', 'AuthKey.p8', 'cert.p12', 'cert.pfx', 'id_ecdsa', 'store.jks'];
const KEY = `ghp_${'a1B2'.repeat(9)}`; // a made-up key
interface Case { readonly keyOf?: 'side' | 'main'; readonly cancels?: boolean; readonly works?: boolean; readonly earlierTry?: boolean | 'same path'; readonly grew?: boolean; readonly creeps?: boolean; readonly capsule?: boolean; readonly logins?: boolean; readonly noNotice?: boolean; readonly ended?: boolean; readonly says?: 'unusable' | 'nothing'; readonly off?: boolean; readonly secret?: 'file' | 'commit'; readonly token?: 'file' | 'commit' | 'taken out'; readonly manyKeys?: boolean; readonly noReceipt?: boolean; readonly late?: 'slow' | 'gone'; readonly film?: boolean; readonly built?: boolean; readonly bigSource?: boolean; readonly mergedMain?: boolean; readonly answers?: boolean; readonly prOpen?: boolean; readonly twoSeats?: boolean }

function prepare(root: string, c: Case) {
  mkdirSync(root, { recursive: true });
  const w = makeWorld(root), shipped = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..')));
  const policy = { ...shipped, hq: { ...shipped.hq, missionCopy: { ...shipped.hq.missionCopy, ...(c.off ? { everyMin: 0 } : {}), ...(c.film || c.built || c.bigSource || c.grew || c.creeps || c.mergedMain ? { copyMb: 1, fileMb: 1 } : {}) } } };
  const io = { policy, storeAbs: join(root, 'store'), objectsFromAbs: w.hq, remoteRepo: '', url: (h: string) => h === FROM ? w.spot : w.next };
  const mails: string[] = [];
  let gone = false, saves = 0, work = w.spot, off = false;
  const snapshot = (goal: string, notice: boolean | 'stopped', folder = work): { copies: ReturnType<typeof parseCopyLines>; left: ReturnType<typeof parseLeftFiles> } | null => {
    if (gone) return null;
    try { const said = execFileSync('bash', ['-c', missionParkScript(goal, policy, notice)], { cwd: folder, encoding: 'utf8', env: { ...process.env, TMPDIR: root } }); return { copies: parseCopyLines(said), left: parseLeftFiles(said) }; }
    catch { return null; }
  };
  const r = rig(join(root, 'fleet'), CELL, h => h === FROM, {
    drain: h => spotDrain(root, h), goingAway: h => spotDrain(root, h)?.signal === 'interrupt',
    parkMission: (_h, _b, goal, stopped) => snapshot(goal, stopped ? 'stopped' : true) !== null,
    saveMissions: (_h, bodies) => { saves++; if (c.late) { gone = c.late === 'gone'; return { copies: [], left: [], late: true }; } const all = bodies.flatMap(x => snapshot(x.goal, false) ?? []); return { copies: all.flatMap(x => x.copies), left: all.flatMap(x => x.left) }; },
    readBatch: h => gone && h === FROM ? { unreachable: 'timed out' } : null,
    fetchCheckpoints: h => gone && h === FROM ? { ok: false, detail: 'timed out' } : liveFetchCheckpoints(h, io),
    seedResume: (h, ck) => liveSeedResume(h, ck, io),
    cancelMission: () => c.cancels === true, machineEnded: () => off,
    mail: (_k, _f, to) => { mails.push(to); return true; },
    readMission: (h, id) => c.says === 'nothing' ? undefined as never : c.says ? { unreachable: 'its answer is no JSON', answered: true }
      : gone && h === FROM ? { unreachable: 'timed out' } : { status: 'running', id },
    openPrs: () => c.prOpen ? [{ number: 7, title: `[fleet] the work (${CELL})`, headRefName: 'work', body: '' }] : [],
  } as Partial<ConductorPorts>, policy);
  const deps = (min: number, seat = 'seat-1'): ConductorDeps => ({ ...r.d(new Date(T0 + min * 60_000)), runId: seat, cellBusy: loadCellBusyPolicy() });
  const minute = (min: number): void => { nodePull(deps(min)); nodeResumeElsewhere(deps(min)); };
  // the body is a mission that runs since minute 0
  const l = readLedger(deps(0)), g = l.goals[CELL]!;
  Object.assign(g, { status: 'placed', host: FROM, batch: 'b1' });
  l.batches.b1 = { id: 'b1', host: FROM, at: new Date(T0).toISOString(), goals: [CELL], state: 'placed', executionPath: c.capsule ? 'capsule' : 'mission', ...(c.noReceipt ? {} : { missionId: 'm1' }) } as unknown as typeof l.batches[string];
  writeFileSync(join(r.dir, 'ledger.json'), JSON.stringify(l));
  if (c.earlierTry) {
    const other = join(root, 'earlier-try');
    const make = (at: string) => execFileSync('git', ['worktree', 'add', '-q', '--detach', other], { cwd: w.spot, env: { ...process.env, GIT_COMMITTER_DATE: at } });
    make('2026-12-21T00:00:00Z'); writeFileSync(join(other, 'earlier'), 'given up');
    if (snapshot(CELL, false, other)?.copies[0]?.state !== 'saved') throw Error('the earlier try left no copy');
    if (c.earlierTry === 'same path') { git(w.spot, ['worktree', 'remove', '--force', other]); make('2026-12-22T00:00:00Z'); work = other; }
  }
  if (c.works !== false) writeFileSync(join(work, 'half'), 'minutes of work');
  if (c.secret) {
    writeFileSync(join(work, 'auth.json'), 'a login'); git(work, ['add', '-f', 'auth.json']);
    if (c.secret === 'commit') git(work, ['commit', '-qm', 'by mistake']);
  }
  if (c.logins) for (const f of LOGINS) { mkdirSync(join(work, f, '..'), { recursive: true }); writeFileSync(join(work, f), 'a login'); git(work, ['add', '-f', f]); }
  if (c.token) {
    writeFileSync(join(work, 'notes'), `the key is ghp_${'a1'.repeat(18)}`); // a made-up key
    if (c.token !== 'file') { git(work, ['add', 'notes']); git(work, ['commit', '-qm', 'by mistake']); }
    if (c.token === 'taken out') writeFileSync(join(work, 'notes'), 'no key any more');
  }
  if (c.manyKeys) for (let n = 0; n < 25; n++) writeFileSync(join(work, `notes-${n + 10}`), `ghp_${'a1'.repeat(18)}`);
  if (c.mergedMain) { // main moved by a large file; HQ has it already
    const seed = join(root, 'seed');
    writeFileSync(join(seed, 'from-main'), c.keyOf === 'main' ? KEY : randomBytes(2 * 2 ** 20)); git(seed, ['add', '-A']); git(seed, ['commit', '-qm', 'main moves']); git(seed, ['push', '-q', 'origin', 'main']);
    git(w.hq, ['fetch', '-q', 'origin']); git(work, ['fetch', '-q', 'origin']); git(work, ['merge', '-q', '--no-ff', '-m', 'merge main', 'origin/main']);
  }
  if (c.keyOf === 'side') {
    git(work, ['checkout', '-qb', 'side']);
    for (const text of [KEY, 'no key any more']) { writeFileSync(join(work, 'notes'), text); git(work, ['add', 'notes']); git(work, ['commit', '-qm', 'aside']); }
    git(work, ['checkout', '-q', '-']); git(work, ['merge', '-q', '--no-ff', '-m', 'side', 'side']);
  }
  const heavy = (file: string, mb: number): void => { mkdirSync(join(work, file, '..'), { recursive: true }); writeFileSync(join(work, file), randomBytes(Math.round(mb * 2 ** 20))); };
  if (c.film) heavy('film', 2);
  if (c.built) { heavy('dist/app', 2); git(work, ['add', '-f', 'dist']); git(work, ['commit', '-qm', 'by mistake']); }
  if (c.bigSource) { heavy('part-1', 1); heavy('part-2', 1); }
  r.hosts = [FROM, TO];
  /** the cloud ends the server, without a warning */
  const end = (min: number): void => {
    gone ||= !c.answers && !c.says; off = c.ended === true;
    if (!c.noNotice) acceptSpotSignal(root, FROM, 'interrupt', new Date(T0 + min * 60_000).toISOString(), T0 + min * 60_000, () => {}, () => {});
  };
  const files = (): string[] => {
    const branch = r.launches[0]?.goals[0]?.base ?? '';
    // saved work is named by its commit since RESUME-BASE-BY-COMMIT; its branch stands only on the server that ran it
    return /^[0-9a-f]{40}$/u.test(branch) ? git(w.next, ['ls-tree', '--name-only', branch]).split('\n').filter(f => f && f !== 'README.md') : [];
  };
  const events = (): Array<{ kind: string; [k: string]: unknown }> => existsSync(join(r.dir, 'events.jsonl')) ? readFileSync(join(r.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x) as { kind: string }) : [];
  // no commit that reached HQ or the next server ever held a key or a login
  const clean = (): boolean => {
    const main = git(w.hq, ['rev-parse', 'origin/main']).trim(); git(w.next, ['fetch', '-q', 'origin']);
    return ![io.storeAbs, w.next].some(x => existsSync(x) && /ghp_|a login/.test(git(x, ['log', '--all', '-p', '--format=', '--not', main])));
  };
  return { commit: () => { git(work, ['commit', '-q', '--allow-empty', '-m', 'one more']); }, vanish: () => { gone = true; }, hosts: (now: string[]) => { r.hosts = now; }, deps, minute, end, files, events, clean, heavy, mails, launches: () => r.launches, saves: () => saves };
}

function run(root: string, c: Case) {
  const { commit, deps, minute, end, files, events, clean, heavy, mails, launches, saves } = prepare(root, c), dir = deps(0).dir;
  minute(1);
  if (c.creeps) for (const n of [1, 2, 3]) { heavy(`part-${n}`, 0.4); minute(n * 10 + 1); }
  if (c.grew) { commit(); heavy('part-1', 1); heavy('part-2', 1); minute(11); }
  minute(3); if (c.late) minute(4);
  const placedWhileWorking = launches().length;
  end(5);
  if (c.twoSeats) {
    nodePull(deps(6));
    writeFileSync(join(dir, 'conductor.lock'), JSON.stringify({ run: 'seat-2', at: new Date(T0 + 6 * 60_000).toISOString() }));
    nodeResumeElsewhere(deps(6));
    if (launches().length) throw Error('a seat moved the goal while another one held the ledger');
    execFileSync('rm', [join(dir, 'conductor.lock')]);
    nodeResumeElsewhere(deps(6, 'seat-2'));
    nodeResumeElsewhere(deps(6));
  } else { minute(6); minute(7); }
  const after = readLedger(deps(7)).goals[CELL];
  return { placedWhileWorking, to: launches().map(x => x.host), files: files(), attempts: after?.attempts ?? null, status: after?.status ?? 'off the queue', saves: saves(),
    copy: !!readCheckpointState(deps(7)).goals[CELL], waits: events().some(e => e.kind === 'old-body-unconfirmed'),
    left: events().filter(e => e.kind === 'mission-copy').flatMap(e => (e.left as string[] | undefined) ?? []).map(x => { const [, kind, , file] = x.split(' '); return `${kind} ${file}`; }), off: events().some(e => e.kind === 'mission-copy-off'), mails, unmeasured: events().some(e => e.kind === 'mission-copy' && e.sec === null), clean: clean() };
}

const base = { placedWhileWorking: 0, to: [TO], files: ['half'], attempts: 0, status: 'placed', saves: 1, copy: true, waits: false, left: [] as string[], off: false, mails: [] as string[], unmeasured: false, clean: true };
const cases: Record<string, readonly [Case, Partial<typeof base>]> = {
  'gone without a notice': [{}, {}],
  'the copy of an earlier try': [{ earlierTry: true, works: false }, { files: [], copy: false }],
  'an earlier try, and now too large to copy': [{ earlierTry: true, bigSource: true }, { files: [], copy: false }],
  'an earlier try in the same folder, and now too large to copy': [{ earlierTry: 'same path', bigSource: true }, { files: [], copy: false }],
  'too large bit by bit': [{ creeps: true }, { files: ['half', 'part-1', 'part-2'], saves: 4 }],
  'its own earlier copy, and now too large to copy': [{ grew: true }, { saves: 2 }],
  'the cloud says it is off, its answer is unusable': [{ says: 'unusable', ended: true }, {}],
  'it answers, and the answer is unusable': [{ says: 'unusable' }, { to: [], files: [], waits: true }],
  'nobody knows whether it answers': [{ says: 'nothing', noReceipt: true }, { to: [], files: [], waits: true }],
  'silent, and the cloud gave no notice': [{ noNotice: true }, { to: [], files: [] }],
  'a capsule batch that still runs there': [{ answers: true, capsule: true }, { to: [], files: [], saves: 0, copy: false, waits: true }],
  'a capsule batch, its server gone': [{ capsule: true }, { files: [], saves: 0, copy: false }],
  'the first server still answers': [{ answers: true }, { to: [], files: [], waits: true }],
  'it still answers, launched and not confirmed yet': [{ answers: true, noReceipt: true }, { to: [], files: [], waits: true }],
  'two seats at once': [{ twoSeats: true }, {}],
  'no copy': [{ works: false }, { files: [], copy: false }],
  'a login file in the folder': [{ secret: 'file' }, { left: ['login auth.json'] }],
  'a login file in a commit': [{ secret: 'commit' }, { left: ['login auth.json'] }],
  'a login file of every other kind': [{ logins: true }, { left: LOGINS.map(f => `login ${f}`) }],
  'a key pasted into a file': [{ token: 'file' }, { left: ['token notes'] }],
  'a key pasted into a commit': [{ token: 'commit' }, { left: ['token notes'] }],
  'a key taken out after its commit': [{ token: 'taken out' }, { files: ['half', 'notes'] }],
  'keys in 25 files': [{ manyKeys: true }, { left: Array.from({ length: 25 }, (_, n) => `token notes-${n + 10}`) }],
  'a copy that does not end': [{ late: 'slow' }, { files: [], copy: false, off: true, mails: ['GUARDIAN'], unmeasured: true }],
  'the server goes while it copies': [{ late: 'gone' }, { files: [], copy: false, unmeasured: true }],
  'a film the work made': [{ film: true }, { left: ['large film'] }],
  'build output in a commit': [{ built: true }, { left: ['build dist/app'] }],
  'source over the size limit': [{ bigSource: true }, { files: [], copy: false }],
  'a key taken out on a side branch that was merged in': [{ keyOf: 'side' }, { files: ['half', 'notes'] }],
  'a made-up key in a test of main, merged in': [{ mergedMain: true, keyOf: 'main' }, { files: ['from-main', 'half'] }],
  'main merged into the work': [{ mergedMain: true }, { files: ['from-main', 'half'] }],
  'copies switched off': [{ off: true }, { files: [], copy: false, saves: 0 }],
  'a pull request is open': [{ prOpen: true }, { to: [], files: [], attempts: null as unknown as number, status: 'off the queue', copy: false }],
};

/** The first server, the wider steps and the stop, over the shipped limits; only what each copy cost is made up. */
function canary(cost: { sec?: number; bytes?: number; hqSec?: number; ok?: boolean; gone?: boolean; summary?: string }) {
  const p = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..'))).hq.missionCopy, s = emptyCheckpointState();
  const servers = ['a', 'b', 'c', 'd', 'e'], asked: number[] = [], said: string[] = [];
  const l = { batches: Object.fromEntries(servers.map(h => [`on-${h}`, { host: h, state: 'placed', executionPath: 'mission', goals: [h] }])),
    goals: Object.fromEntries(servers.map(h => [h, { status: cost.summary ? 'failed' : 'placed', host: h, batch: `on-${h}`, summary: cost.summary }])) };
  const round = (n: number, policy = p): number => {
    const now = new Date(T0 + n * p.everyMin * 60_000), r = copyHosts(l, s, policy, now, () => true);
    said.push(...r.events.map(e => e.kind));
    for (const h of r.hosts) noteCopy(s, h, now, { ok: cost.ok ?? !cost.gone, gone: cost.gone === true, hqSec: cost.hqSec ?? 3, goals: [h], lines: cost.gone ? [] : [{ goal: h, sec: cost.sec ?? 3, bytes: cost.bytes ?? 1000, state: 'saved' }] });
    return r.hosts.size;
  };
  for (let n = 0; n < 12; n++) asked.push(round(n));
  return { asked: [...new Set(asked)], said, restarted: round(13, { ...p, restart: p.restart + 1 }) };
}
const steps: Record<string, readonly [Parameters<typeof canary>[0], ReturnType<typeof canary>]> = {
  'quick and small copies': [{}, { asked: [1, 3, 5], said: ['mission-copy-wider', 'mission-copy-wider'], restarted: 5 }],
  'a copy that is slow': [{ sec: 21 }, { asked: [1, 0], said: ['mission-copy-off'], restarted: 1 }],
  'too much in an hour': [{ bytes: 201 * 2 ** 20 }, { asked: [1, 0], said: ['mission-copy-off'], restarted: 1 }],
  'too much time at HQ': [{ hqSec: 601 }, { asked: [1, 0], said: ['mission-copy-off'], restarted: 1 }],
  'copies that fail': [{ ok: false }, { asked: [1, 0], said: ['mission-copy-off'], restarted: 1 }],
  'servers that go while they copy': [{ gone: true }, { asked: [1], said: [], restarted: 1 }],
  'work broken by a copy': [{ summary: "fatal: Unable to create '.git/index.lock'" }, { asked: [1, 0], said: ['mission-copy-off'], restarted: 1 }],
  'slow but allowed copies': [{ sec: 18 }, { asked: [1], said: [], restarted: 1 }],
};

/** The refill loop asks the cloud itself: its question, the actuator, the notice file and the pass are the real ones, only the cloud's answer is made up.
 *  `ended` = the server is gone already and there is no room for a while · `warned` = it still works for two minutes, and one of its two missions is done. */
async function noticed(root: string, how: 'ended' | 'warned' | 'unread') {
  const c = prepare(root, how !== 'ended' ? { answers: true, cancels: true } : {}), ports = c.deps(3).ports, said = T0 + 4 * 60_000, bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true }); mkdirSync(join(root, 'spot-workers'), { recursive: true });
  const code = how === 'ended' ? 'instance-terminated-no-capacity' : 'marked-for-termination';
  writeFileSync(join(bin, 'aws'), `#!/bin/bash\necho '${JSON.stringify([{ instanceId: 'i-01', code, at: new Date(said).toISOString().replace('.000Z', '+00:00') }])}'\n`, { mode: 0o755 });
  writeFileSync(join(root, 'spot-workers', 'fleet.json'), JSON.stringify({ workers: [{ host: FROM, instanceId: 'i-01', provider: 'aws', offerId: 'a', market: 'spot', state: 'ready' }] }));
  const io: LeavingIo = { root, askS: 5, goingAwayDir: join(root, 'going-away'), writeGoingAway, offer: () => ({ provider: 'aws', region: 'sim-region' }),
    ask: (arg, timeout) => spawnSync('bash', [DEFAULT_SPOT_ACTUATOR, 'leaving', '-', JSON.stringify(arg)], { encoding: 'utf8', timeout, env: { ...process.env, ELANOUS_CLOUD_CLI_DIR: bin } }) };
  let min = 5, asked = 0;
  const now = () => new Date(T0 + min * 60_000);
  Object.assign(ports, { clock: () => +now(), endedBatches: async () => [], askLeaving: (rows: readonly BatchRow[]) => { asked++; askLeaving({ dir: c.deps(0).dir, now: now(), runId: 'sim' }, root, rows, io); } });
  c.minute(1);
  let deaf = how === 'unread';
  if (how !== 'ended') { // a second mission of that server has ended; nobody has read its answer yet
    const l = readLedger(c.deps(3)), head = 'd'.repeat(40);
    l.goals[DONE] = { ...l.goals[CELL]!, id: DONE, title: DONE, batch: 'b2' };
    l.batches.b2 = { ...l.batches.b1!, id: 'b2', goals: [DONE], missionId: 'm2' };
    writeFileSync(join(c.deps(0).dir, 'ledger.json'), JSON.stringify(l));
    Object.assign(ports, { readMission: (_h: string, _b: string, id?: string) => id === 'm2' ? { status: 'done', id, summary: `CHILD_RESULT ${DONE} pr=9 head=${head}` } : { status: 'running', id },
      prViewFault: () => deaf ? 'i/o timeout' : null, prView: () => deaf ? null : ({ state: 'OPEN', branch: 'done', head, isDraft: false, title: DONE }) });
  } else { c.vanish(); c.hosts([FROM]); }
  const p = c.deps(3).policy.refill, loop = () => refillLoop(() => c.deps(min), { ...p, loopSec: 1.5, everySec: 0.3, leavingSec: 0.6, roomSec: 0.3 });
  await loop();
  const early = c.launches().length;
  if (how === 'ended') { min = 9; c.hosts([FROM, TO]); await loop(); }
  if (how === 'unread') { deaf = false; c.vanish(); min = 6; Object.assign(ports, { readMission: () => ({ unreachable: 'timed out' }) }); nodeHarvest(c.deps(min)); }   // GitHub answers again when the server is gone
  const seen = c.events().filter(e => e.kind === 'reclaimed-goes-on').map(e => [e.cell, e.from, e.to, e.sec]), done = readLedger(c.deps(min)).goals[DONE];
  return { early, to: c.launches().map(x => [x.host, ...x.goals.map(g => g.id)]), files: c.files(), seen, heard: c.events().filter(e => e.kind === 'cloud-asked').length, asked: asked > 0, done: done ? [done.status, done.pr] : null };
}
const NOTICED = {
  ended: { early: 0, to: [[TO, CELL]], files: ['half'], seen: [[CELL, FROM, TO, 300]], heard: 1, asked: true, done: null },
  warned: { early: 1, to: [[TO, CELL]], files: ['half'], seen: [[CELL, FROM, TO, 60]], heard: 1, asked: true, done: ['done', 9] },
  unread: { early: 1, to: [[TO, CELL]], files: ['half'], seen: [[CELL, FROM, TO, 60]], heard: 1, asked: true, done: ['done', 9] },
};

/** The three-minute copy of a capsule body, read back from HQ's store: the files of its work that arrived. */
function capsuleCopy(root: string, does: (put: (f: string, text: string) => void, commit: () => void, spot: (...args: string[]) => void, main: (f: string, text: string) => void) => void): string[] {
  mkdirSync(root, { recursive: true });
  const w = makeWorld(root), policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..'))), storeAbs = join(root, 'store');
  const baseSha = git(w.spot, ['rev-parse', 'HEAD']).trim();
  does((f, text) => writeFileSync(join(w.spot, f), text), () => { git(w.spot, ['add', '-fA']); git(w.spot, ['commit', '-qm', 'work']); }, (...args) => git(w.spot, args),
    (f, text) => { const seed = join(root, 'seed'); writeFileSync(join(seed, f), text); git(seed, ['add', '-A']); git(seed, ['commit', '-qm', 'main moves']); git(seed, ['push', '-q', 'origin', 'main']); for (const x of [w.hq, w.spot]) git(x, ['fetch', '-q', 'origin']); });
  const live = liveCapsuleSnapshot({ goalId: CELL, baseSha, refPrefix: policy.capsule.refPrefix, neverCopy: policy.capsule.neverCopy, checkout: () => w.spot });
  live.snapshot('interval', false); live.dispose();
  const main = git(w.hq, ['rev-parse', 'origin/main']).trim();
  liveFetchCheckpoints(FROM, { policy, storeAbs, objectsFromAbs: w.hq, remoteRepo: '', url: () => w.spot });
  if (/ghp_|a login/.test(git(storeAbs, ['log', '--all', '--cc', '-p', '--format=', '--not', main]))) return ['a secret reached HQ'];
  const ref = git(storeAbs, ['for-each-ref', '--format=%(refname)']).split('\n').find(x => x.endsWith(`/${CELL}`));
  // against the main HQ has: a file of main that the copy would take back shows here too
  return ref ? git(storeAbs, ['diff', '--name-only', main, ref]).split('\n').filter(f => f && f !== 'README.md') : [];
}
const capsules: Record<string, Parameters<typeof capsuleCopy>[1]> = {
  'committed source': (put, commit) => { put('half', 'x'); commit(); },
  'a login beside it in a commit': (put, commit) => { put('half', 'x'); put('auth.json', 'a login'); commit(); },
  'a login not committed': (put, commit) => { put('half', 'x'); commit(); put('auth.json', 'a login'); },
  'a key beside it in a commit': (put, commit) => { put('half', 'x'); put('notes', KEY); commit(); },
  'a key taken out after its commit': (put, commit) => { put('half', KEY); commit(); put('half', 'x'); commit(); },
  'a key taken out on a side branch that was merged in': (put, commit, spot) => { spot('checkout', '-qb', 'side'); put('half', KEY); commit(); put('half', 'x'); commit(); spot('checkout', '-q', 'main'); spot('merge', '-q', '--no-ff', '-m', 'side', 'side'); },
  'a key written while merging main, and taken out while merging it again': (put, commit, spot, main) => { for (const text of [KEY, 'x']) { main('test-of-main', text.slice(0, 3)); spot('merge', '-q', '--no-ff', '--no-commit', 'origin/main'); put('half', text); commit(); } },
  'a made-up key in a test of main, merged in': (put, commit, spot, main) => { put('half', 'x'); commit(); main('test-of-main', KEY); spot('merge', '-q', '--no-ff', '-m', 'main', 'origin/main'); },
  'the same, with a login in a commit': (put, commit, spot, main) => { put('half', 'x'); put('auth.json', 'a login'); commit(); main('test-of-main', KEY); spot('merge', '-q', '--no-ff', '-m', 'main', 'origin/main'); },
};

/** The live question about a mission, over a made-up ssh: only no word at all means that the server may be gone. */
function heard(root: string, said: string, rc: number): string {
  const policy = loadFleetConductorPolicy();
  const { ports } = liveDeps({ input: { vars: { seatState: root, stateRoot: root } } } as never, { policy: { ...policy, placement: { ...policy.placement, sshArgv: ['bash', '-c', `echo '${said}'; exit ${rc}`] } } });
  const r = ports.readMission!(FROM, 'b1', '00000000-0000-4000-8000-000000000001');
  return 'status' in r ? r.status : r.answered ? 'answered' : 'silent';
}
const words: ReadonlyArray<readonly [string, number, string]> = [['{}', 0, 'answered'], ['{"status":"unknown"}', 0, 'answered'], ['not json', 0, 'answered'], ['', 1, 'answered'],
  ['', 255, 'silent'], ['{"status":"running"}', 0, 'running'], ['{"status":"cancelled"}', 0, 'cancelled']];   // an official cancel is no failure (#55319)

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RECLAIMED-BODY-GOES-ON-PROOF', title: 'The work of a server that was taken back goes on once, on another server, from the copy HQ has',
  async run(ctx) {
    const wrong = Object.entries(cases).flatMap(([name, [c, want]], i) => {
      const got = run(join(ctx.universeRoot, `case-${i}`), c), full = { ...base, ...want };
      ctx.recorder.event('reclaimed-body', { name, got });
      return JSON.stringify(got) === JSON.stringify(full) ? [] : [{ name, got, want: full }];
    });
    for (const how of ['ended', 'warned', 'unread'] as const) {
      const got = await noticed(join(ctx.universeRoot, `cloud-${how}`), how);
      ctx.recorder.event('cloud-asked', { how, got });
      if (JSON.stringify(got) !== JSON.stringify(NOTICED[how])) wrong.push({ name: `the loop asks the cloud: ${how}`, got, want: NOTICED[how] } as never);
    }
    for (const [name, does] of Object.entries(capsules)) {
      const got = capsuleCopy(join(ctx.universeRoot, `capsule-${name.replaceAll(' ', '-')}`), does);
      if (JSON.stringify(got) !== '["half"]') wrong.push({ name: `a capsule: ${name}`, got, want: ['half'] } as never);
    }
    for (const [said, rc, want] of words) {
      const got = heard(ctx.universeRoot, said, rc);
      if (got !== want) wrong.push({ name: `the server says ${said} (${rc})`, got, want } as never);
    }
    for (const [name, [cost, want]] of Object.entries(steps)) {
      const got = canary(cost);
      ctx.recorder.event('copy-steps', { name, got });
      if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push({ name, got, want } as never);
    }
    return wrong.length ? { ok: false as const, reason: 'the work of a reclaimed server', diff: JSON.stringify(wrong) } : { ok: true as const };
  },
}];
