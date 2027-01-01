// THE-DISK-CIRCLE-CLOSES · made-up servers, the real room tick, the real test-folder pass on real folders, a real mail store.
// S: 12-31 ten of 33 servers stood under their line, two since the morning. The request about each went to a seat that only acknowledges.
// Q: does a server come back by itself, and does one that cannot end with the right person, once?
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRoomPolicy, ROOM_BY, roomTick, type RoomPolicy } from '../../../guardian/host-room.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { openDeletionList } from '../../../kit/reap/listed-first.js';
import { loadTestFolderPolicy, runTestFolders, type TestFolderReceipt } from '../../../kit/reap/test-folders.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const START = Date.parse('2026-12-31T00:00:00Z'), MIN = 60_000; // not-policy: the scene's clock
const KB = 2 ** 20; // not-policy: KB in a GB
const HOST = 'sim-spot';

/** One rented server. Each folder of a finished test weighs 8 GB; the pass is the shipped one, by the shipped rule. */
function server(root: string, freeWithAll: number, folders: string[], over: Partial<RoomPolicy> = {}) {
  const tmp = join(root, 'tmp'), state = join(root, 'state'); mkdirSync(tmp, { recursive: true }); mkdirSync(state, { recursive: true });
  let now = START, silent = false, state0: 'active' | 'retired' = 'active', last: TestFolderReceipt | null = null, worktrees: unknown = null;
  const add = (name: string, hoursOld: number) => {
    const dir = join(tmp, name), when = new Date(now - hoursOld * 60 * MIN);
    mkdirSync(dir); writeFileSync(join(dir, 'a.txt'), 'a'); utimesSync(join(dir, 'a.txt'), when, when); utimesSync(dir, when, when);
  };
  folders.forEach(f => add(f, 20));
  const had = folders.length;
  const policy: RoomPolicy = { ...loadRoomPolicy(), clean: 0, clean_host: '', test_folders_host: '*', kept_work_host: '', failed_copies_host: '', ended_run_state_host: '', ...over };
  const here = { roots: [tmp], work_roots: [], sim_roots: [] }; // only this folder, never the machine's own
  const pass = () => {
    const list = openDeletionList(join(state, 'listed.json'), new Date(now), 60);
    last = runTestFolders({ apply: true, policy: { ...loadTestFolderPolicy(), ...here }, list, stateRoot: join(root, 'none') }, { now: () => now, uid: process.getuid!(), inUse: () => '', freeBytes: () => 0 });
    list.save();
  };
  const ssh = async (_: string, script: string) => {
    const say = (stdout: string, status = 0) => ({ status, stdout, stderr: '', startMs: now, endMs: now });
    if (silent) return say('', 255);
    if (script.includes('--test-folders')) { const before = last; pass(); return say(JSON.stringify({ schema: 'test-folders-answer/1', started: true, last: before })); }
    if (script.includes('gc --worktrees')) return say(JSON.stringify(worktrees));
    const free = freeWithAll + 8 * (had - readdirSync(tmp).filter(n => folders.includes(n)).length);
    return say(`FREE ${free * KB}\nTOTAL ${480 * KB}\nRAM ${64 * KB}\nSWAP 0\nAVAIL ${40 * KB}`);
  };
  const mail = <T>(use: (m: ReturnType<typeof openMsgStore>) => T): T => { mkdirSync(join(state, 'msg'), { recursive: true }); const m = openMsgStore(join(state, 'msg/messages.db')); try { return use(m); } finally { m.close(); } };
  return { tmp, add, silence: (on: boolean) => { silent = on; }, end: () => { state0 = 'retired'; }, worktrees: (answer: unknown) => { worktrees = answer; },
    async until(minute: number) {
      for (; now <= START + minute * MIN; now += 10 * MIN) {
        const fact = { host: HOST, hq: false, paid: true, paidApproved: true, preemptible: true, roles: ['hand'], health: 'healthy', priority: 0, ncpu: 8, note: null, source: 'default', state: state0, tags: ['cloud:gcp'] } as never;
        const r = await roomTick(state, { hosts: state0 === 'active' ? [fact] : [], left: state0 === 'active' ? [] : [fact], ssh, ledger: join(state, 'world.jsonl'), now: () => new Date(now), policy, hqHost: 'sim-hq' });
        assert.ok(r.outcome === 'ok' || silent, JSON.stringify(r));
      }
    },
    open: () => failures(state).filter(f => f.by === ROOM_BY && f.closed === undefined).length,
    told: (seat: string) => mail(m => m.list(seat, 0, 50).map(x => ({ id: x.id, body: x.body }))),
    ack: (seat: string) => mail(m => { for (const x of m.list(seat, 0, 50)) m.ack(seat, x.id); }),
    room: () => JSON.parse(readFileSync(join(state, 'loop-agents/heal/room.json'), 'utf8')).hosts[HOST],
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'THE-DISK-CIRCLE-CLOSES', title: 'A server under its disk line comes back by itself; one that cannot ends with one person, once',
  async run(ctx) {
    const base = mkdtempSync('/tmp/disk-circle-scene-'); // the runner's folder may lie under a state root where test ledgers are refused
    try {
      // C1 it falls under the line, cleans itself and is back; nobody is told
      const a = server(join(base, 'back'), 28, ['elanous-test-one', 'elanous-test-two', 'elanous-test-three']);
      await a.until(20);
      a.add('elanous-test-late', 20);            // finished, but made after the list was written
      a.add('thesis', 90);                       // no test's name
      await a.until(80);
      const mid = { open: a.open(), left: readdirSync(a.tmp).sort() };
      await a.until(140);
      ctx.recorder.event('circle.back', { mid, open: a.open(), room: a.room() ?? null, guardian: a.told('GUARDIAN').length, person: a.told('DIRECTOR').length });
      assert.deepEqual([a.open(), a.room(), a.told('GUARDIAN').length, a.told('DIRECTOR').length, a.told('OP').length], [0, undefined, 0, 0, 0]);
      // C3 only what an earlier list named went: the late one was still there when the others were gone, and work is never named
      assert.deepEqual(mid.left, ['elanous-test-late', 'thesis']);
      assert.ok(existsSync(join(a.tmp, 'thesis/a.txt')));

      // C2 nothing can go: one person hears of it once in 24 hours, with the one command that would help; an acknowledgement ends nothing
      const b = server(join(base, 'stays'), 28, []);
      b.add('thesis', 90);
      await b.until(140);
      assert.equal(b.told('DIRECTOR').length, 0);
      await b.until(150); b.ack('DIRECTOR');
      await b.until(24 * 60);
      const told = b.told('DIRECTOR');
      ctx.recorder.event('circle.told', { told, open: b.open() });
      assert.deepEqual([told.length, b.told('GUARDIAN').length, b.open(), existsSync(join(b.tmp, 'thesis/a.txt'))], [1, 0, 1, true]);
      assert.match(told[0]!.body, /Free space now: 28\.0 GB, measured 2026-12-31T02:30:00\.000Z\..*clean-up is off.*What would help: eln ops-value set 'host-room\.yaml#kept_work_host' 'sim-spot' --by OP --why 'short of disk' --until 2027-01-14T02:30:00\.000Z \..*not with an acknowledgement/u);

      // E1 a server that stopped taking work is told of after half an hour, clean-up or not; with every step on, what is left is to give it no work
      const all = { kept_work_host: '*', ended_run_state_host: '*', failed_copies_host: '*', leftover_copies_host: '*', kept_work_every_min: 100_000 };
      const c = server(join(base, 'stop'), 9, [], all);
      await c.until(30);
      assert.deepEqual(c.told('DIRECTOR').map(m => /What would help: (.*?) \./u.exec(m.body)?.[1]), [`eln fleet park ${HOST} --reason 'short of disk'`]);
      // E2 it answers no more: the message says «not measured», never an old number; nor is a clean-up of last week told as this one
      const d = server(join(base, 'silent'), 9, [], { clean_host: HOST });
      d.worktrees({ schema: 'hand-wt-age-answer/1', last: { schema: 'hand-wt-age-receipt/1', at: '2026-12-24T03:00:00.000Z', removed: ['/x/fc-1/tree'], freedBytes: 0, freeMbAfter: 39_200, kept: { recent: 31, 'hq-no-answer': 10 } } });
      await d.until(20); d.silence(true); await d.until(80);
      const silent = d.told('DIRECTOR');
      ctx.recorder.event('circle.silent', { silent });
      assert.equal(silent.length, 1);
      assert.match(silent[0]!.body, /Free space now: not measured\. The clean-up was started there and has no result since the shortage began\. What stays, and why: 31 recent, 10 hq-no-answer\./u);
      assert.doesNotMatch(silent[0]!.body, /38[.]\d GB|39[_.]?200/u);
      // E3 a clean-up of this shortage is told with its own time and what stayed
      const e = server(join(base, 'cleaned'), 9, [], { clean_host: HOST });
      e.worktrees({ schema: 'hand-wt-age-answer/1', last: { schema: 'hand-wt-age-receipt/1', at: '2026-12-31T00:10:00.000Z', removed: ['/x/fc-2/tree'], freedBytes: 0, freeMbAfter: 39_200, kept: { 'mission-unpublished': 4 } } });
      await e.until(30);
      assert.match(e.told('DIRECTOR')[0]!.body, /Free space now: 9\.0 GB, measured 2026-12-31T00:30:00\.000Z\. The clean-up there \(2026-12-31T00:10:00\.000Z\) removed 1 work folders\. What stays, and why: 4 mission-unpublished\./u);
      // E4 the server ended before anybody was told: its case closes and nobody is called
      const g = server(join(base, 'ended'), 9, []);
      await g.until(20); g.end(); await g.until(120);
      ctx.recorder.event('circle.ended', { open: g.open(), person: g.told('DIRECTOR').length });
      assert.deepEqual([g.open(), g.told('DIRECTOR').length], [0, 0]);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { rmSync(base, { recursive: true, force: true }); }
  },
}];
