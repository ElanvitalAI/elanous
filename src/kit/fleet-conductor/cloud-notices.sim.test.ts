// Done-when: AWS says a reclaim of a spot that HQ cannot reach: HQ closes it at once and its check is back in line · advice only keeps new work away.
// Done-when: The same reclaim from the spot and from the cloud is dealt with once · a machine that is not our running spot, an old notice and a strange text do nothing.
// Done-when: The line starts again by itself, and more than two minutes without an answer is one line in the events.
// The process of the trigger and its ports are real. Stand-ins: `aws` answers from a folder, ssh runs the command in a folder.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spotDrain } from '../../worker/spot-park.js';
import { liveDeskStore } from '../gate-desk/live.js';
import { cloudLine, readNotice, type CloudMessage } from './cloud-notices.js';

// waits between two looks at the files of another process
const until = async (ok: () => boolean, ms: number): Promise<number> => { const t = Date.now(); while (!ok()) { if (Date.now() - t > ms) throw Error(`not within ${ms} ms: ${ok}`); await Bun.sleep(50); } return Date.now() - t; };
const said = (type: string, id: string, at = new Date(), detail = {}): string => JSON.stringify({ source: 'aws.ec2', 'detail-type': type, time: at.toISOString(), detail: { 'instance-id': id, ...detail } });
const reclaim = (id: string, at?: Date): string => said('EC2 Spot Instance Interruption Warning', id, at, { 'instance-action': 'terminate' });

test('a reclaim that only the cloud says reaches the real listener, and each reclaim is dealt with once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cloud-')), state = join(root, 'state'), seat = join(root, 'seat'), bin = join(root, 'bin'), queue = join(root, 'queue'), lines = join(root, 'ssh.log');
  const dir = join(state, 'loop-agents/fleet-conductor'), res = join(seat, 'RES/graph-state/spot-workers'), at = new Date().toISOString(), id = (n: number) => `i-0000000${n}`;
  const row = (host: string, n: number, more = {}) => ({ host, market: 'spot', state: 'ready', provider: 'aws', instanceId: id(n), launchedAt: at, ...more });
  for (const d of [dir, res, bin, queue, join(root, 'spot-two/.elanous/spot')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(res, 'fleet.json'), JSON.stringify({ schema: 1, preemptions: [], workers: [row('spot-mute', 1), row('spot-two', 2), row('spot-advised', 3), row('spot-ended', 4, { endedAt: at }), row('fixed-one', 5, { market: 'on-demand' }), row('spot-old', 6)] }));
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  writeFileSync(join(bin, 'ssh'), `#!/bin/bash\nwhile [ "$1" = -o ]; do shift 2; done\necho "$1" >> ${lines}\n[ "$1" = spot-two ] || exit 255\nexport HOME="${root}/$1"; shift\nexec sh -c "$*"\n`, { mode: 0o755 });
  writeFileSync(join(bin, 'aws'), `#!${process.execPath}
const fs = require('fs'), a = process.argv.slice(2), q = ${JSON.stringify(queue)};
if (a[1] === 'get-queue-url') console.log(JSON.stringify({ QueueUrl: 'made-up' }));
else if (a[1] === 'delete-message-batch') for (const e of JSON.parse(a[a.indexOf('--entries') + 1])) fs.rmSync(q + '/' + e.ReceiptHandle);
else { const f = fs.readdirSync(q); if (f.length) console.log(JSON.stringify({ Messages: f.map(x => ({ ReceiptHandle: x, Body: fs.readFileSync(q + '/' + x, 'utf8') })) })); else await new Promise(r => setTimeout(r, 200)); }
`, { mode: 0o755 });
  const desk = liveDeskStore(state); desk.write({ schema: 1, key: 'check', kind: 'sim-scene', by: 'sim', params: {}, attempt: 1, host: 'spot-mute', status: 'running', queuedAt: at, updatedAt: at, submittedAt: at });
  const context = join(root, 'context.json'); writeFileSync(context, JSON.stringify({ runId: 'sim', input: { vars: { stateRoot: state, seatState: seat } } }));
  const child = Bun.spawn([process.execPath, join(import.meta.dir, 'graph-nodes.ts'), 'move', 'until-next'], { stdout: 'pipe', stderr: 'pipe',
    env: { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}`, ELANOUS_GRAPH_CONTEXT: context, ELANOUS_STATE_DIR: state, ELANOUS_SEAT_STATE: seat } });
  try {
    await until(() => existsSync(lines) && readFileSync(lines, 'utf8').includes('spot-two'), 60_000);   // 출처: 12-23 a cold start on a loaded server took 20 s
    execFileSync('bash', ['scripts/res/spot-notice-watch.sh', 'spot-two', 'aws', '--simulate'], { env: { ...process.env, HOME: join(root, 'spot-two') } });
    await until(() => spotDrain(state, 'spot-two')?.signal === 'interrupt', 10_000);
    const now = new Date();
    writeFileSync(join(queue, 'a'), reclaim(id(1), now)); writeFileSync(join(queue, 'b'), reclaim(id(2), now)); writeFileSync(join(queue, 'c'), said('EC2 Instance Rebalance Recommendation', id(3), now));
    writeFileSync(join(queue, 'd'), reclaim(id(4), now)); writeFileSync(join(queue, 'e'), reclaim(id(5), now)); writeFileSync(join(queue, 'f'), reclaim(id(6), new Date(Date.now() - 3_600_000))); writeFileSync(join(queue, 'g'), 'not json');
    await until(() => spotDrain(state, 'spot-mute')?.signal === 'interrupt', 10_000);   // 출처: the goal of DIRECTOR 12-23, notice to HQ within 10 s
    await until(() => readdirSync(queue).length === 0, 10_000);
    expect(Date.parse(spotDrain(state, 'spot-mute')!.time) - +now).toBe(120_000);   // 출처: EC2 leaves two minutes after its notice
    expect(desk.read('check')).toMatchObject({ status: 'queued' });
    expect(spotDrain(state, 'spot-advised')?.signal).toBe('rebalance');
    for (const h of ['spot-ended', 'fixed-one', 'spot-old']) expect(spotDrain(state, h)).toBeNull();
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { kind: string; step: string; host: string });
    expect(events.filter(e => e.kind === 'spot-move').map(e => [e.step, e.host])).toEqual([['heard', 'spot-two'], ['heard', 'spot-mute']]);
    writeFileSync(join(dir, 'spot-move-listener.json'), JSON.stringify({ pid: process.pid, at }));   // the next window is there
    await until(() => child.exitCode !== null, 10_000);
    expect(child.exitCode).toBe(0);
  } finally { child.kill(); await child.exited; rmSync(root, { recursive: true, force: true }); }
}, 120_000);

test('the line comes back by itself, and a long silence is said once', async () => {
  let t = 0, n = 0; const says: string[] = [], took: string[] = [], over: string[] = [];
  const message: CloudMessage = { receipt: 'r', notice: readNotice(reclaim('i-00000001', new Date(0))) };
  const answers = [[], null, null, null, null, [message], [message]];
  await cloudLine({ receive: async () => { t += 50_000; return answers[n++]!; }, done: async r => { over.push(...r); } },
    { region: '', queue: '', waitSec: 1, retrySec: 0, lostSec: 120, staleSec: 1000, noticeSec: 1, adviceMin: 1 },
    { open: () => n < answers.length, now: () => t, say: (step, sec) => says.push(`${step} ${sec}`), take: x => { took.push(x.instanceId); return took.length > 1; } });
  expect(says).toEqual(['lost 150', 'back 250']);
  expect(took).toHaveLength(2); expect(over).toEqual(['r']);   // not dealt with the first time, so it stayed on the queue
  expect(readNotice(said('EC2 Spot Instance Interruption Warning', 'i-00000001'))).toBeNull();
});
