// Done-when: A spot without a goal of the fleet says it is taken back: HQ knows within 10 s, gives it nothing new, and its running check is back in line.
// Done-when: The time of the last answer stands in one small file, and when nobody listens for two minutes the minute node starts a listener, once.
// Done-when: One connection per running spot, none to a spot that ended · the listener ends when the next one is there, and closes its connections.
// The process is the one the trigger starts, with its real ports. Stand-ins: ssh runs the command in a folder, and the notice is the drill of the real watch.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spotDrain } from '../../worker/spot-park.js';
import { readGoingAwayFacts } from '../../worker/fleet-pool-live.js';
import type { Heard } from './spot-move.js';
import { liveDeskStore } from '../gate-desk/live.js';

const until = async (ok: () => boolean, ms: number): Promise<number> => { const t = Date.now(); while (!ok()) { if (Date.now() - t > ms) throw Error(`not within ${ms} ms: ${ok}`); await Bun.sleep(50); } return Date.now() - t; };

test('a spot with only a check on it is heard within ten seconds, and the listener hands over', async () => {
  const root = mkdtempSync(join(tmpdir(), 'heard-')), state = join(root, 'state'), seat = join(root, 'seat'), bin = join(root, 'bin'), lines = join(root, 'ssh.log');
  const dir = join(state, 'loop-agents/fleet-conductor'), listener = join(dir, 'spot-move-listener.json'), res = join(seat, 'RES/graph-state/spot-workers');
  const at = new Date().toISOString(), row = (host: string, more = {}) => ({ host, market: 'spot', state: 'ready', provider: 'aws', instanceId: `i-${host}`, launchedAt: at, ...more });
  for (const d of [dir, res, bin, ...['spot-one', 'spot-two'].map(h => join(root, h, '.elanous/spot'))]) mkdirSync(d, { recursive: true });
  writeFileSync(join(res, 'fleet.json'), JSON.stringify({ schema: 1, workers: [row('spot-one'), row('spot-two'), row('spot-gone', { state: 'gone', endedAt: at }), row('spot-own', { market: 'on-demand' })], preemptions: [] }));
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  writeFileSync(join(bin, 'ssh'), `#!/bin/bash\nwhile [ "$1" = -o ]; do shift 2; done\necho "$1" >> ${lines}\nexport HOME="${root}/$1"; shift\nexec sh -c "$*"\n`, { mode: 0o755 });
  const desk = liveDeskStore(state), job = { schema: 1 as const, key: 'check', kind: 'sim-scene', by: 'sim', params: {}, attempt: 1, host: 'spot-one', status: 'running' as const, queuedAt: at, updatedAt: at, submittedAt: at };
  desk.write(job); desk.write({ ...job, key: 'other', host: 'spot-two' });
  const context = join(root, 'context.json'); writeFileSync(context, JSON.stringify({ runId: 'sim', input: { vars: { stateRoot: state, seatState: seat } } }));
  const env = { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}`, ELANOUS_GRAPH_CONTEXT: context, ELANOUS_STATE_DIR: state, ELANOUS_SEAT_STATE: seat, ELANOUS_CONFIG_DIR: join(root, 'config') }, node = join(import.meta.dir, 'graph-nodes.ts');
  const child = Bun.spawn([process.execPath, node, 'move', 'until-next'], { stdout: 'pipe', stderr: 'pipe', env });
  try {
    await until(() => existsSync(lines) && readFileSync(lines, 'utf8').trim().split('\n').length === 2, 60_000);   // 출처: 12-23 a cold start on a loaded server took 20 s
    execFileSync('bash', ['scripts/res/spot-notice-watch.sh', 'spot-one', 'aws', '--simulate'], { env: { ...process.env, HOME: join(root, 'spot-one') } });
    const heard = await until(() => spotDrain(state, 'spot-one')?.signal === 'interrupt', 10_000);   // 출처: the goal of DIRECTOR 12-23, notice to HQ within 10 s
    await until(() => desk.read('check')?.status !== 'running', 5_000);
    expect(heard).toBeLessThan(10_000);
    expect(desk.read('check')).toMatchObject({ status: 'queued' });
    expect(desk.read('other')?.status).toBe('running');
    expect(spotDrain(state, 'spot-two')).toBeNull();
    const fp = readFileSync('graphs/policies/fleet-pool.yaml', 'utf8').match(/going_away_dir:\s*(\S+)/)![1]!;
    expect([...readGoingAwayFacts(join(seat, fp), Date.now()).keys()]).toEqual(['spot-one']);
    expect(readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.kind === 'spot-move')).toMatchObject([{ step: 'heard', host: 'spot-one', goals: [] }]);
    expect(readFileSync(lines, 'utf8').trim().split('\n').sort()).toEqual(['spot-one', 'spot-two']);   // one connection each, kept open
    expect(child.exitCode).toBeNull();
    const heardFile = join(dir, 'spot-move-heard.json');
    await until(() => 'spot-one' in (JSON.parse(readFileSync(heardFile, 'utf8')) as Heard).servers, 15_000);   // 출처: written every 5 s
    const said = JSON.parse(readFileSync(heardFile, 'utf8')) as Heard;
    expect([said.pid, Date.now() - Date.parse(said.at) < 15_000]).toEqual([child.pid, true]);   // 출처: written every 5 s, three times that on a loaded server
    writeFileSync(listener, JSON.stringify({ pid: process.pid, at }));   // the next window is there
    await until(() => child.exitCode !== null, 10_000);
    expect(child.exitCode).toBe(0);
    expect(JSON.parse((await new Response(child.stdout).text()).trim().split('\n').at(-1)!)).toMatchObject({ outcome: 'ok', watched: 2 });
    // nobody listens any more: the minute node leaves a fresh one alone, and starts one when the last word is too old
    const minute = () => execFileSync(process.execPath, [node, 'checkpoint'], { env, encoding: 'utf8', timeout: 60_000 }), fresh = JSON.parse(readFileSync(heardFile, 'utf8')) as Heard;
    writeFileSync(heardFile, JSON.stringify({ ...fresh, at: new Date().toISOString(), queue: new Date().toISOString() })); minute();
    expect(JSON.parse(readFileSync(listener, 'utf8')).pid).toBe(process.pid);
    writeFileSync(heardFile, JSON.stringify({ ...fresh, at: new Date(Date.now() - 130_000).toISOString() }));   // 출처: ten seconds past move.silent_sec
    expect(minute()).toContain('"revived":"listener"');
    await until(() => JSON.parse(readFileSync(listener, 'utf8')).pid !== process.pid, 60_000);
    expect(minute()).not.toContain('revived');   // the new one has its time to begin
  } finally { try { writeFileSync(listener, JSON.stringify({ pid: process.pid, at })); } catch { /* no folder */ } await Bun.sleep(1500); child.kill(); await child.exited; rmSync(root, { recursive: true, force: true }); }
}, 180_000);
