// PAVILION-3D-LINE — a whole class presses «photo → 3D» at once: the real relay, client and Meshy adapter on a clock of our own.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import rawPolicy from '../../../graphs/policies/compute-grant.yaml';
import { runInLine, runTaken, type LinePlace, type SeatEntry } from './client.js';
import { GrantFiles } from './files.js';
import { holdMicros, loadGrantPolicy, parseGrantPolicy } from './policy.js';
import { meshyAdapter, runpodServerlessAdapter } from './providers.js';
import { makeGrantRelay } from './relay.js';
import { KeptRuns, settleUnfinishedRuns } from './run-line.js';
import { GrantStore } from './store.js';

const JOB = 'image-to-3d-meshy';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const photo = (n: number) => ({ image_b64: Buffer.concat([Buffer.from(PNG, 'base64'), Buffer.from(`photo ${n}`)]).toString('base64') });
const policy = parseGrantPolicy({ ...rawPolicy, line: { ...rawPolicy.line, answer_within_ms: 1 } });
const price = holdMicros(policy.jobs[JOB]!);
const glb = Buffer.concat([Buffer.from('glTF'), Buffer.alloc(16)]);

function classroom(people: number, makeSeconds: number) {
  const root = mkdtempSync(join(tmpdir(), 'run-line-'));
  let t = Date.parse('2027-01-04T03:00:00Z');
  const alarms: Array<{ at: number; ring(): void }> = [];
  const sleep = (ms: number) => new Promise<void>((ring) => { alarms.push({ at: t + ms, ring }); });
  const store = new GrantStore(join(root, 'grants.db'), () => new Date(t));
  const tasks = new Map<string, number>();
  const provider = async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { const id = `task-${String(tasks.size).padStart(6, '0')}`; tasks.set(id, t); return Response.json({ result: id }); }
    const id = url.split('/').pop()!;
    return Response.json(t - tasks.get(id)! >= makeSeconds * 1000 ? { status: 'SUCCEEDED', model_urls: { glb: 'https://assets.meshy.ai/a.glb' } } : { status: 'IN_PROGRESS' });
  };
  let alive = { on: true };
  const never = new Promise<never>(() => {});
  const start = (mine = alive) => makeGrantRelay({ store, policy: () => policy, now: () => t, keyFor: async () => 'synthetic-key-0123456789', peer: () => '203.0.113.48',
    files: new GrantFiles(store.db, join(root, 'files'), () => policy.files, { now: () => t, fetch: async () => new Response(glb) }),
    adapters: { meshy: meshyAdapter({ fetch: (async (url: string, init?: RequestInit) => mine.on ? provider(url, init) : never) as never, sleep: (ms) => mine.on ? sleep(ms) : never, now: () => t, maxConcurrent: policy.line!.lanes.meshy!.atOnce }) } }); // wait-reason: the provider pause on the made-up clock; a relay that was switched off never wakes
  let relay = start();
  const grant = store.createGrant({ label: 'NURION Class', provider: 'meshy', secretRef: 'X', budgetMicros: price * people * 2, perSeatMicros: price, expiresAt: '2099-01-01T00:00:00.000Z',
    allow: [JOB], runsPerHour: 20, concurrent: 1 });
  const { code } = store.share(grant.id, people, null);
  const seats = Array.from({ length: people }, (_, i): SeatEntry => {
    const r = store.redeem(code, `install-line-${String(i).padStart(4, '0')}`, `Student ${i}`);
    if (!r.ok) throw new Error(r.refusal);
    return { relay: 'https://relay.test', grant: grant.id, seat: r.seat.id, token: r.token, from: 'NURION Class', jobs: [JOB], until: '2099-01-01T00:00:00.000Z', redeemedAt: '2027-01-04T03:00:00.000Z' };
  });
  const send = (url: string, init?: RequestInit) => relay.handle(new Request(url, init));
  const began = t;
  return {
    store, seats, tasks, grant,
    press: (who: number, input: Record<string, unknown> | undefined = photo(who), signal?: AbortSignal, onPlace?: (p: LinePlace | null) => void) => runInLine(seats[who]!, JOB, input, send, { sleep, signal, onPlace }),
    look: (who: number) => runInLine(seats[who]!, JOB, undefined, send, { sleep }),
    taken: (who: number, run: string) => runTaken(seats[who]!, run, send),
    plain: (who: number, signal: AbortSignal) => relay.handle(new Request('https://relay.test/v1/grant/run', { method: 'POST', signal, headers: { authorization: `Bearer ${seats[who]!.token}` }, body: JSON.stringify({ job: JOB, input: photo(who) }) })),
    paid: () => store.committed(grant.id) / price,
    seconds: () => (t - began) / 1000,
    restart() { alive.on = false; alive = { on: true }; settleUnfinishedRuns(store, () => price); relay = start(); },
    /** let every open promise move, then ring the next alarm, until `until` holds */
    async pass(until: () => boolean) {
      for (;;) {
        for (let i = 0; i < 40; i++) await new Promise((go) => setImmediate(go));
        await new Promise((go) => setTimeout(go, 3)); // wait-reason: the relay's 1 ms first answer is on the real clock
        if (until()) return;
        alarms.sort((a, b) => a.at - b.at);
        const next = alarms.shift();
        if (!next) throw new Error('nothing left to wait for');
        t = Math.max(t, next.at);
        next.ring();
        while (alarms[0]?.at === next.at) alarms.shift()!.ring();
      }
    },
    close() { store.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

/** The same crowd at a RunPod endpoint with `workers` workers, while our line lets eight through. */
async function atRunPod(people: number, workers: number, makeSeconds: number) {
  const root = mkdtempSync(join(tmpdir(), 'run-line-pod-'));
  let t = Date.parse('2027-01-04T03:00:00Z');
  const began = t;
  const alarms: Array<{ at: number; ring(): void }> = [];
  const sleep = (ms: number) => new Promise<void>((ring) => { alarms.push({ at: t + ms, ring }); });
  const mine = structuredClone(policy);
  mine.line!.lanes['runpod-serverless']!.atOnce = 8;
  const job = mine.jobs['image-to-3d']!, hold = holdMicros(job);
  const queue: Array<{ id: string; from: number }> = []; // when a worker takes each run
  const free = Array.from({ length: workers }, () => t);
  let canceled = 0;
  const fetch = async (url: string) => {
    if (url.endsWith('/run')) { free.sort((a, b) => a - b); const from = Math.max(t, free[0]!); free[0] = from + makeSeconds * 1000; const id = `job-${queue.length}`; queue.push({ id, from }); return Response.json({ id, status: 'IN_QUEUE' }); }
    if (url.includes('/cancel/')) { canceled++; return Response.json({ status: 'CANCELLED' }); }
    const from = queue.find((q) => q.id === url.split('/').pop())!.from;
    if (t < from) return Response.json({ status: 'IN_QUEUE' });
    if (t < from + makeSeconds * 1000) return Response.json({ status: 'IN_PROGRESS' });
    return Response.json({ status: 'COMPLETED', executionTime: makeSeconds * 1000, output: { glb_gz_b64: Buffer.from(Bun.gzipSync(glb)).toString('base64') } });
  };
  const store = new GrantStore(join(root, 'grants.db'), () => new Date(t));
  const relay = makeGrantRelay({ store, policy: () => mine, now: () => t, keyFor: async () => 'synthetic-key-0123456789', peer: () => '203.0.113.48',
    files: new GrantFiles(store.db, join(root, 'files'), () => mine.files, { now: () => t, fetch: async () => new Response(glb) }),
    adapters: { 'runpod-serverless': runpodServerlessAdapter({ host: { endpoint: 'made-up', usdPerHour: 1 }, fetch: fetch as never, sleep, now: () => t }) } });
  const grant = store.createGrant({ label: 'NURION Class', provider: 'runpod', secretRef: 'X', budgetMicros: hold * people * 2, perSeatMicros: hold, expiresAt: '2099-01-01T00:00:00.000Z', allow: ['image-to-3d'], runsPerHour: 20, concurrent: 1 });
  const { code } = store.share(grant.id, people, null);
  const got: Array<{ ok: boolean; at: number }> = [];
  const told: Array<{ who: number; at: number; seconds: number }> = [];
  const done: number[] = [];
  try {
    for (let who = 0; who < people; who++) {
      const r = store.redeem(code, `install-pod-${String(who).padStart(4, '0')}`, `Student ${who}`);
      if (!r.ok) throw new Error(r.refusal);
      const seat: SeatEntry = { relay: 'https://relay.test', grant: grant.id, seat: r.seat.id, token: r.token, from: 'NURION Class', jobs: ['image-to-3d'], until: '2099-01-01T00:00:00.000Z', redeemedAt: '2027-01-04T03:00:00.000Z' };
      void runInLine(seat, 'image-to-3d', photo(who), (url, init) => relay.handle(new Request(url, init)), { sleep, onPlace: (p) => { if (p) told.push({ who, at: (t - began) / 1000, seconds: p.seconds }); } })
        .then((r) => { done[who] = (t - began) / 1000; got.push({ ok: !!r?.ok, at: done[who]! }); });
    }
    while (got.length < people) {
      for (let i = 0; i < 40; i++) await new Promise((go) => setImmediate(go));
      await new Promise((go) => setTimeout(go, 3)); // wait-reason: the relay's 1 ms first answer is on the real clock
      if (got.length === people) break;
      alarms.sort((a, b) => a.at - b.at);
      const next = alarms.shift();
      if (!next) throw new Error('nothing left to wait for');
      t = Math.max(t, next.at); next.ring();
      while (alarms[0]?.at === next.at) alarms.shift()!.ring();
    }
    const last = done.indexOf(Math.max(...done));
    // after a worker should have started: how far the told end was from the real one, for the person who waited longest
    const off = told.filter((p) => p.who === last && p.at > 200).map((p) => (p.at + p.seconds) / done[last]!);
    return { made: got.filter((g) => g.ok).length, runs: queue.length, canceled, last: done[last]! / 60, off: [Math.min(...off), Math.max(...off)] };
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
}

// 48 people, 120 s a model. The endpoint may really have fewer workers than the line was told.
for (const [workers, lastMinutes] of [[8, 12], [2, 48]] as const) {
  test(`RunPod with ${workers} workers behind a line of eight: everyone gets one, and the told minutes follow the real workers`, async () => {
    const r = await atRunPod(48, workers, 120);
    if (process.env.LINE_NUMBERS) console.log(JSON.stringify({ workers, ...r }));
    expect([r.made, r.runs, r.canceled]).toEqual([48, 48, 0]);
    expect(Math.round(r.last / lastMinutes)).toBe(1);
    expect(r.off.map((o) => Math.round(o * 20))).toEqual([20, 20]);
  }, 60_000);
}

// 48 people, 8 at once = 6 rounds
for (const [makeSeconds, lastMinutes] of [[90, 9], [180, 18]] as const) {
  test(`48 people press at once, ${makeSeconds} s a model: everyone gets one, everyone pays once`, async () => {
    const room = classroom(48, makeSeconds);
    try {
      const got: Array<{ ok: boolean; at: number }> = [];
      const first: Array<LinePlace | null | undefined> = [];
      room.seats.forEach((_, who) => { void room.press(who, photo(who), undefined, (p) => { first[who] ??= p ?? undefined; }).then((r) => got.push({ ok: !!r?.ok, at: room.seconds() })); });
      await room.pass(() => got.length === 48);
      const last = Math.max(...got.map((g) => g.at));
      if (process.env.LINE_NUMBERS) console.log(JSON.stringify({ makeSeconds, got: got.filter((g) => g.ok).length, tasks: room.tasks.size, paid: room.paid(), lastMinutes: last / 60, lastWasTold: first[47], half: got.map((g) => g.at).sort((a, b) => a - b)[23]! / 60 }));
      expect([got.filter((g) => g.ok).length, room.tasks.size, room.paid()]).toEqual([48, 48, 48]);
      expect(first[47]?.ahead).toBe(39);
      expect(Math.round(last / 30) / 2).toBe(lastMinutes);
    } finally { room.close(); }
  }, 60_000);
}

test('pressing twice, closing the app and coming back: one place, one model, one payment', async () => {
  const room = classroom(2, 60);
  try {
    const closed = new AbortController();
    const gone = room.press(0, photo(0), closed.signal).catch(() => 'closed');
    const second = room.press(0);
    await room.pass(() => room.tasks.size === 1);
    closed.abort();
    const answer = await Promise.all([gone, (async () => { let r: unknown; void second.then((x) => { r = x; }); await room.pass(() => !!r); return r; })()]);
    expect([answer[0], (answer[1] as { ok: boolean }).ok, room.tasks.size, room.paid()]).toEqual(['closed', true, 1, 1]);
    // the app opened again: the result is still there, until it says it has the file
    const back = await room.look(0);
    expect(back?.ok).toBe(true);
    await room.taken(0, back!.run!);
    expect(await room.look(0)).toBeNull();
    expect(room.paid()).toBe(1);
  } finally { room.close(); }
}, 30_000);

test('a cut connection after the start: the paid model is kept for the seat · one who left the line pays nothing', async () => {
  const room = classroom(9, 60);
  try {
    const cut = new AbortController();
    const all = Array.from({ length: 8 }, (_, who) => room.plain(who, cut.signal));
    await room.pass(() => room.tasks.size === 8);
    const leaving = new AbortController();
    const ninth = room.plain(8, leaving.signal);
    await room.pass(() => true);
    leaving.abort(); cut.abort();
    let over = 0;
    for (const a of [...all, ninth]) void a.then(() => { over++; });
    await room.pass(() => over === 9);
    expect([room.tasks.size, room.paid(), (await room.look(0))?.ok, (await room.look(8))?.ok]).toEqual([8, 8, true, false]);
  } finally { room.close(); }
}, 30_000);

test('the relay restarts: who waited is asked again for free, a model already being made is fetched under its number', async () => {
  const room = classroom(9, 60);
  try {
    const got: boolean[] = [];
    room.seats.forEach((_, who) => { void room.press(who).then((r) => got.push(!!r?.ok)); });
    await room.pass(() => room.tasks.size === 8);
    room.restart();
    await room.pass(() => got.length === 9);
    expect([got.filter(Boolean).length, room.tasks.size, room.paid()]).toEqual([9, 9, 9]);
  } finally { room.close(); }
}, 30_000);

test('the real «grant serve» starts over what the last one left: a waiting run costs nothing, a taken one is fetched for free', async () => {
  const root = mkdtempSync(join(tmpdir(), 'run-line-serve-'));
  const env = { ...process.env, ELANOUS_CONFIG_DIR: root, ELANOUS_STATE_DIR: root };
  delete (env as Record<string, string | undefined>).ELANOUS_GRANT_RELAY_LOCAL;
  mkdirSync(join(root, 'compute-grant'), { recursive: true });
  const seed = new GrantStore(join(root, 'compute-grant', 'grants.db'));
  const grant = seed.createGrant({ label: 'NURION Class', provider: 'meshy', secretRef: 'X', budgetMicros: price * 9, perSeatMicros: price, expiresAt: '2099-01-01T00:00:00.000Z', allow: [JOB], runsPerHour: 20, concurrent: 1 });
  const { code } = seed.share(grant.id, 2, null);
  const runs = new KeptRuns(seed.db);
  const tokens = [0, 1].map((n) => {
    const seat = seed.redeem(code, `install-serve-${n}000`, `Student ${n}`);
    if (!seat.ok) throw new Error(seat.refusal);
    const run = seed.admitRun(seat.token, { id: JOB, runnable: true, holdMicros: price });
    if (!run.ok) throw new Error(run.refusal);
    runs.open({ job_ref: run.jobRef, grant_id: grant.id, seat_id: seat.seat.id, job: JOB, input_hash: 'x', created_ms: Date.now() }, 86_400_000);
    if (n) runs.making(run.jobRef, 'task-of-the-last-relay');
    return seat.token;
  });
  seed.close();
  const main = `import { Command } from 'commander'; import { registerGrantCommands } from '${join(import.meta.dir, 'cli.ts')}'; const p = new Command(); registerGrantCommands(p); await p.parseAsync(['bun', 'eln', 'grant', 'serve', '--port', '0']);`;
  const server = Bun.spawn([process.execPath, '-e', main], { env, cwd: join(import.meta.dir, '..', '..', '..'), stdout: 'pipe', stderr: 'pipe' });
  try {
    let said = '';
    for await (const part of server.stdout) { said += new TextDecoder().decode(part); if (said.includes('relay on')) break; }
    const url = /http:\/\/[^ ]+/u.exec(said)?.[0];
    if (!url) throw new Error(`the relay did not start: ${said}${await new Response(server.stderr).text()}`);
    const look = async (token: string) => (await fetch(`${url}/v1/grant/run?job=${JOB}`, { headers: { authorization: `Bearer ${token}` } })).json() as Promise<{ state: string; answer?: { request_id?: string } }>;
    expect((await look(tokens[0]!)).state).toBe('again');
    expect((await look(tokens[1]!)).answer?.request_id).toBe('task-of-the-last-relay');
    const after = new GrantStore(join(root, 'compute-grant', 'grants.db'));
    expect(after.committed(grant.id)).toBe(price);
    after.close();
  } finally { server.kill(); await server.exited; rmSync(root, { recursive: true, force: true }); }
}, 30_000);

test('the number of workers a relay host names is the length of its RunPod counter', () => {
  const root = mkdtempSync(join(tmpdir(), 'run-line-host-'));
  const before = process.env.ELANOUS_GRANT_RELAY_LOCAL;
  try {
    const file = join(root, 'relay.yaml');
    writeFileSync(file, 'relay:\n  runpod_serverless: { endpoint: made-up, usd_per_hour: 1, max_workers: 7 }\n');
    process.env.ELANOUS_GRANT_RELAY_LOCAL = file;
    expect(loadGrantPolicy().line!.lanes['runpod-serverless']!.atOnce).toBe(7);
  } finally {
    if (before === undefined) delete process.env.ELANOUS_GRANT_RELAY_LOCAL; else process.env.ELANOUS_GRANT_RELAY_LOCAL = before;
    rmSync(root, { recursive: true, force: true });
  }
});
