// Done-when: A spot that HQ has no way into told the relay that it is taken back: HQ knows within 10 s, gives it nothing new, and its running check is back in line, once.
// Done-when: No question goes to the relay while no such spot runs or while the value is 0, and one connection serves all of them.
// Done-when: The spot tells the relay at once and does not wait for its next beat.
// The process is the one the trigger starts, with its real ports, and the relay's store is a real one. Stand-in: ssh runs the command in a folder.
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { spotDrain } from '../../worker/spot-park.js';
import { readGoingAwayFacts } from '../../worker/fleet-pool-live.js';
import { untilNotice } from '../compute-grant/spot-cell.js';
import { GrantStore } from '../compute-grant/store.js';
import { liveDeskStore } from '../gate-desk/live.js';
import { setOpsValue } from '../ops-values/door.js';
import { readRelayNotices, RelayNotices } from './relay-notices.js';

const until = async (ok: () => boolean, ms: number): Promise<number> => { const t = Date.now(); while (!ok()) { if (Date.now() - t > ms) throw Error(`not within ${ms} ms: ${ok}`); await Bun.sleep(50); } return Date.now() - t; };
const notice = (host: string) => ({ schema: 1, host, provider: 'aws', source: 'aws-instance-action', noticeAt: new Date().toISOString(), goneBy: new Date(Date.now() + 120_000).toISOString() });

test('a spot without a way in is heard through the relay within ten seconds, and only while one runs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-heard-')), state = join(root, 'state'), seat = join(root, 'seat'), bin = join(root, 'bin'), lines = join(root, 'ssh.log');
  const pull = parse(readFileSync('graphs/policies/spot-pull.yaml', 'utf8')) as { read_cli: string; read_store: string };
  const dir = join(state, 'loop-agents/fleet-conductor'), listener = join(dir, 'spot-move-listener.json'), res = join(seat, 'RES/graph-state/spot-workers'), relay = join(root, 'relay', pull.read_store);
  const at = new Date().toISOString(), row = (host: string, more = {}) => ({ host, market: 'spot', transport: 'gateway', state: 'ready', provider: 'aws', instanceId: `i-${host}`, launchedAt: at, ...more });
  for (const d of [dir, res, bin, join(relay, '..')]) mkdirSync(d, { recursive: true });
  const fleet = (workers: object[]) => writeFileSync(join(res, 'fleet.json'), JSON.stringify({ schema: 1, workers, preemptions: [] }));
  fleet([]);
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  const store = new GrantStore(relay);
  for (const h of ['pull-one', 'pull-two']) store.db.run('INSERT INTO expected_cells(instance,launch,created,lease,expires,heartbeat) VALUES(?,?,?,?,?,?)', [`i-${h}`, '{}', Date.now(), Date.now() + 600_000, Date.now() + 600_000, Date.now()]);
  writeFileSync(join(bin, 'ssh'), `#!/bin/bash\nwhile [ "$1" = -o ]; do shift 2; done\necho "$1" >> ${lines}\nexport HOME="${root}/relay"\nexec perl -pe 'BEGIN { $| = 1 } s#^${pull.read_cli.split(' ')[0]}#${process.execPath}#' | sh\n`, { mode: 0o755 });
  writeFileSync(join(bin, 'aws'), '#!/bin/bash\nsleep 1\nexit 1\n', { mode: 0o755 });
  const desk = liveDeskStore(state), job = { schema: 1 as const, key: 'check', kind: 'sim-scene', by: 'sim', params: {}, attempt: 1, host: 'pull-one', status: 'running' as const, queuedAt: at, updatedAt: at, submittedAt: at };
  desk.write(job); desk.write({ ...job, key: 'other', host: 'pull-two' });
  const context = join(root, 'context.json'); writeFileSync(context, JSON.stringify({ runId: 'sim', input: { vars: { stateRoot: state, seatState: seat } } }));
  const set = await setOpsValue({ key: 'guardian-spot-workers/gateway.yaml#gateway.admin', value: 'keeper@relay-host', by: 'GUARDIAN', why: 'fixture' }, { stateRoot: state });
  if (!set.ok) throw Error(JSON.stringify(set));
  const listen = () => Bun.spawn([process.execPath, join(import.meta.dir, 'graph-nodes.ts'), 'move', 'until-next'], { stdout: 'pipe', stderr: 'pipe',
    env: { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}`, ELANOUS_GRAPH_CONTEXT: context, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SEAT_STATE: seat, ELANOUS_CONFIG_DIR: join(root, 'config') } });
  let child = listen();
  const heardFile = join(dir, 'spot-move-heard.json'), events = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.kind === 'spot-move');
  try {
    await until(() => existsSync(heardFile), 60_000);   // 출처: 12-23 a cold start on a loaded server took 20 s
    await Bun.sleep(3000);   // wait-reason: three passes of the listener without such a spot
    expect(existsSync(lines)).toBe(false);
    fleet([row('pull-one'), row('pull-two'), row('pull-old', { state: 'draining' })]);
    await until(() => existsSync(lines), 30_000);   // 출처: the listener reads the fleet every 10 s
    await Bun.sleep(1000);   // wait-reason: the question is at the relay before the notice comes
    store.db.run('UPDATE expected_cells SET notice=? WHERE instance=?', [JSON.stringify(notice('pull-one')), 'i-pull-one']);
    expect(await until(() => spotDrain(state, 'pull-one')?.signal === 'interrupt', 10_000)).toBeLessThan(10_000);   // 출처: the goal of DIRECTOR 12-23, notice to HQ within 10 s
    await until(() => desk.read('check')?.status !== 'running', 5_000);
    expect(desk.read('check')).toMatchObject({ status: 'queued' });
    expect(desk.read('other')?.status).toBe('running');
    const fp = readFileSync('graphs/policies/fleet-pool.yaml', 'utf8').match(/going_away_dir:\s*(\S+)/)![1]!;
    expect([...readGoingAwayFacts(join(seat, fp), Date.now()).keys()]).toEqual(['pull-one']);
    await until(() => 'pull-two' in JSON.parse(readFileSync(heardFile, 'utf8')).servers, 30_000);   // 출처: one question lasts refill.probe_timeout_sec, 20 s
    expect(spotDrain(state, 'pull-two')).toBeNull();
    expect(events()).toMatchObject([{ step: 'heard', host: 'pull-one', goals: [] }]);
    expect(readFileSync(lines, 'utf8').trim().split('\n').length).toBe(1);   // one connection for both servers, kept open
    expect(readFileSync(lines, 'utf8').trim()).toBe('keeper@relay-host');
    // A server that appears while a question is open, and is taken back at once: the same question brings its notice.
    store.db.run('INSERT INTO expected_cells(instance,launch,created,lease,expires,heartbeat,notice) VALUES(?,?,?,?,?,?,?)', ['i-pull-new', '{}', Date.now(), Date.now() + 600_000, Date.now() + 600_000, Date.now(), JSON.stringify(notice('pull-new'))]);
    fleet([row('pull-two'), row('pull-new')]);
    expect(await until(() => spotDrain(state, 'pull-new')?.signal === 'interrupt', 14_000)).toBeLessThan(14_000);   // 출처: the listener reads the fleet every 10 s, and one look at the store is 3 s
    // Switched off: the real policy loads with 0, the next listener runs and asks the relay nothing.
    const off = await setOpsValue({ key: 'fleet-conductor.yaml#move.relay_sec', value: 0, by: 'TC', why: 'fixture' }, { stateRoot: state });
    if (!off.ok) throw Error(JSON.stringify(off));
    const before = child.pid, asks = readFileSync(lines, 'utf8');
    writeFileSync(listener, JSON.stringify({ pid: process.pid, at })); await until(() => child.exitCode !== null, 45_000);   // 출처: the ssh of this test leaves its question running, up to 20 s; the real one ends it
    child = listen();
    const now = () => { try { return JSON.parse(readFileSync(heardFile, 'utf8')) as { pid: number; servers: object }; } catch { return null; } };
    await until(() => now()?.pid === child.pid, 60_000);   // 출처: a cold start, as above
    await Bun.sleep(3000);   // wait-reason: three passes of the listener with such a spot in the list
    expect([child.exitCode, child.pid === before, now()!.servers, readFileSync(lines, 'utf8')]).toEqual([null, false, {}, asks]);
  } finally { writeFileSync(listener, JSON.stringify({ pid: process.pid, at })); await Bun.sleep(1500); child.kill(); await child.exited; store.close(); rmSync(root, { recursive: true, force: true }); }
}, 240_000);

test('the servers of one pass share a question, a strange answer is none, and a notice for another server counts for none', async () => {
  const asked: string[][] = [], answers: Array<string | null> = [JSON.stringify([{ instance: 'a', notice: notice('one') }, { instance: 'b', notice: notice('other') }]), 'no store', null];
  let answered = 0;
  const line = new RelayNotices({ ask: async s => { asked.push(JSON.parse(s)); return answers.shift()!; }, close: () => {} }, known => JSON.stringify(known));
  const [one, two] = await Promise.all([line.ask('one', 'a', () => answered++), line.ask('two', 'b', () => answered++)]);
  expect([one?.provider, two, answered]).toEqual(['aws', null, 2]);
  expect([await line.ask('three', 'c', () => answered++), await line.ask('three', 'c', () => answered++), answered]).toEqual([null, null, 2]);
  expect(asked).toEqual([[], ['a', 'b'], ['a', 'b']]);
  expect((await line.ask('one', 'a'))?.provider).toBe('aws'); expect(asked.length).toBe(3);   // told once, known from then on
  expect([readRelayNotices('[]')?.size, readRelayNotices('')]).toEqual([0, null]);
  line.close();
});

test('a server that appears while a question is open is heard in that question', async () => {
  let answer = (_: string | null): void => {}, questions = 0;
  const line = new RelayNotices({ ask: () => { questions++; return new Promise(ok => { answer = ok; }); }, close: () => {} }, known => JSON.stringify(known));
  const said: string[] = [], first = line.ask('one', 'a').then(n => said.push(`one ${n?.provider}`)), late = async () => line.ask('late', 'b').then(n => said.push(`late ${n?.provider}`));
  await Bun.sleep(5);
  const second = late(); answer(JSON.stringify([{ instance: 'b', notice: notice('late') }]));   // it appeared, then its notice came
  await second; await first;
  expect([said.sort(), questions]).toEqual([['late aws', 'one undefined'], 1]);
  // Its notice came before the listener knew the server: it is there at the first question about it.
  const other = line.ask('one', 'a'); await Bun.sleep(5); answer(JSON.stringify([{ instance: 'c', notice: notice('early') }])); await other;
  expect([(await line.ask('early', 'c'))?.provider, questions]).toEqual(['aws', 2]);
  line.close();
});

test('the wait for the next beat ends with a notice', async () => {
  const t = Date.now(); let said = false; setTimeout(() => { said = true; }, 300);
  await untilNotice(30_000, () => said);
  expect(Date.now() - t).toBeLessThan(5000);   // 출처: one look a second, on a loaded server
  const u = Date.now(); await untilNotice(200, () => false);
  expect(Date.now() - u).toBeGreaterThanOrEqual(195);
});
