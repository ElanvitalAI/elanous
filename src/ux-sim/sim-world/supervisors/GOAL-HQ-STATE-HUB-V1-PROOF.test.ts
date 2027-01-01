import { add } from '../../../release-loop/feature-store.js';
import { createViews } from '../../../kit/hq-query-gate/views.js';
import * as config from '../../../elanous-config-dir.js';
import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentHome } from '../../../loop-agent/memory.js';
import { readAgents } from '../../../kit/supervisor-index/owners.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { liveHqGatePolicy } from '../../../kit/hq-query-gate/index.js';

test('HQ-STATE-HUB-V1 | internal reads, incremental feed, fresh CLI parity, loss of nexus', async () => {
  const home = mkdtempSync(join(tmpdir().length > 60 ? '/tmp' : tmpdir(), 'hub-')), root = join(home, 'state');
  mkdirSync(join(root, 'els'), { recursive: true });
  mkdirSync(join(root, 'cos'));
  // A never-ticked row derives "since" from the wall clock. Pin every row to a real tick.
  for (const a of readAgents(process.cwd())) {
    const dir = agentHome(root, a.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'last-tick.json'), JSON.stringify({ at: new Date(Date.now() - 86400000).toISOString() }));
  }
  const feed = join(root, 'cos/intake.jsonl');
  writeFileSync(feed, '{"at":1}\n');
  const env = { HOME: home, PATH: process.env.PATH, ELANOUS_STATE_DIR: root, ELANOUS_HQ_GATE_URL: '' };
  // Keep the synthetic ELS socket alive after the HTTP listener stops. The sync caller blocks this test thread.
  const host = Bun.spawn([process.execPath, '-e', `
    import { handleHqQuery } from './src/kit/hq-query-gate/serve.ts';
    import { setElanousConfigDir } from './src/elanous-config-dir.ts';
    setElanousConfigDir(process.env.ELANOUS_STATE_DIR, 'flag');
    import { elsSocketPath } from './src/els/protocol.ts';
    Bun.listen({unix:elsSocketPath(), socket:{data(s) {
      s.end(JSON.stringify({exitCode:0,message:JSON.stringify({workspaces:[],tabs:[],panes:[]})})+'\\n');
    }}});
    let requests = 0;
    const server = Bun.serve({hostname:'127.0.0.1',port:0,fetch(req) {
      if (new URL(req.url).pathname === '/count') return Response.json(requests);
      requests++;
      return handleHqQuery(req);
    }});
    process.on('SIGUSR2', () => {server.stop(true); console.log('stopped')});
    console.log(server.url.origin);
  `], { env, stdout: 'pipe', stderr: 'inherit' });
  const reader = host.stdout.getReader();
  const line = async () => new TextDecoder().decode((await reader.read()).value).trim();
  try {
    env.ELANOUS_HQ_GATE_URL = await line();
    const side = ['side', 'ls', '--json'], board = ['release', 'checklist', 'status'];
    const ask = (args: string[], fresh = false) => {
      const url = new URL('/hq/q', env.ELANOUS_HQ_GATE_URL);
      if (fresh) url.searchParams.set('fresh', '1');
      for (const arg of args) url.searchParams.append('a', arg);
      return fetch(url);
    };
    const run = (args: string[], off = '') => spawnElanousSync(['--config-dir', root, ...args], { stateDir: root, encoding: 'utf8',
      env: { ...env, ELANOUS_HQ_GATE_OFF: off } });
    for (const args of [['work','claim'], ['decisions','raise'], ['release','checklist','set']])
      expect((await ask(args)).status).toBe(409);
    for (const args of [side, board]) {
      const res = await ask(args, true), stdout = await res.text();
      expect([res.status, res.status === 200 ? '' : stdout]).toEqual([200, '']);
      expect(res.headers.has('x-eln-as-of')).toBeTrue();
      expect(res.headers.has('x-eln-source-offsets')).toBeTrue();
      const cli = run(args, '1');
      expect(cli.pid).not.toBe(0);
      expect([cli.status, cli.stdout, cli.stderr]).toEqual([Number(res.headers.get('x-eln-exit')), stdout, '']);
    }
    let starts = 0;
    for (let i = 0; i < 200; i++) {
      const r = run(i % 2 ? side : board, process.env.MUTATE_HUB);
      if (r.pid) starts++;
      expect(r.status).toBe(0);
      expect(starts).toBe(0);
    }
    const bytesRead = async () => (await (await fetch(env.ELANOUS_HQ_GATE_URL + '/hq/q/stats')).json() as { model: Record<string, number> }).model['door.bytesRead'];
    const initial = await bytesRead();
    const before = JSON.parse(String(run(side).stdout)).organs[0].members.alive;
    const delta = JSON.stringify({ at: Date.now() }) + '\n';
    appendFileSync(feed, delta);
    await Bun.sleep(liveHqGatePolicy().tickMs);
    expect(await bytesRead()).toBe(initial + 9 + Buffer.byteLength(delta));
    const after = run(side);
    expect(JSON.parse(String(after.stdout)).organs[0].members.alive).toBe(before + 1);
    // E9: keep the inode and grow the file, but remove the live event.
    const inode = statSync(feed).ino;
    const replacement = JSON.stringify({ at: 1, body: 'longer replacement event' }) + '\n';
    writeFileSync(feed, replacement);
    expect(statSync(feed).ino).toBe(inode);
    const rewritten = await ask(side, true);
    expect(rewritten.status).toBe(200);
    const cli = run(side, '1');
    expect(await rewritten.text()).toBe(String(cli.stdout));
    expect(await bytesRead()).toBe(initial + 9 + Buffer.byteLength(delta) + (9 + Buffer.byteLength(delta)) + Buffer.byteLength(replacement));

    // E8: even a successful hub response must never replace a custom child.
    const count = async () => (await fetch(env.ELANOUS_HQ_GATE_URL + '/count')).json();
    const requests = await count();
    const bin = join(home, 'isolated.mjs');
    writeFileSync(bin, "console.log('isolated'); process.exit(23)");
    const child = spawnElanousSync(side, { bin, env, stateDir: root, encoding: 'utf8' });
    expect([child.stdout, child.status]).toEqual(['isolated\n', 23]);
    const other = spawnElanousSync(board, { env, stateDir: join(home, 'other') });
    expect(other.pid).not.toBe(0);
    expect(await count()).toBe(requests);
    const status = run(board);
    expect(status.pid).toBe(0);
    host.kill('SIGUSR2');
    expect(await line()).toBe('stopped');
    const fallback = run(side);
    expect(fallback.pid).not.toBe(0);
    expect([fallback.status, fallback.stdout]).toEqual([cli.status, cli.stdout]);
    const boardFallback = run(board);
    expect(boardFallback.pid).not.toBe(0);
    expect([boardFallback.status, boardFallback.stdout]).toEqual([status.status, status.stdout]);
  } finally { host.kill(); await host.exited; rmSync(home, { recursive: true, force: true }); }
}, 60000);

test('HQ-STATE-HUB-V1 | board event cursor, expired view, LRU and bounded fallback policy', async () => {
  const prev = config.getElanousConfigDirOverride(), source = config.getElanousConfigDirOverrideSource();
  const root = mkdtempSync(join('/tmp', 'board-'));
  const policy = { ...liveHqGatePolicy(join(root, 'missing.yaml')) };
  expect(policy.queries.has('checklist-status')).toBeTrue();
  let now = Date.now();
  const views = createViews(() => policy, () => now);
  const q = { query: 'checklist-status', version: '0.0.1', json: true } as const;
  try {
    config.setElanousConfigDir(root, 'flag');
    for (const id of ['A', 'B']) {
      add(q.version, { id, title: id, updatedBy: 'sim', updatedAt: new Date(now).toISOString(), status: 'yellow' });
      const a = await views.read({ ...q, fresh: true });
      expect(a.kind === 'answered' && JSON.parse(a.stdout).items.at(-1).id).toBe(id);
    }
    expect(views.stats.eventsRead).toBe(2);
    const other = { ...q, version: '0.0.2' };
    await views.read(other);
    await views.read(q);
    policy.memoryBytes = 1024;
    expect((await views.read({ ...other, fresh: true })).kind).toBe('answered');
    expect(views.stats.evictions).toBe(1);
    policy.memoryBytes = 1;
    expect((await views.read({ ...other, fresh: true })).kind).toBe('needs-cli');
    expect(views.stats.evictions).toBe(2);
    policy.memoryBytes = liveHqGatePolicy().memoryBytes;
    await views.read(q);
    now += policy.maxAgeMs + 1;
    expect((await views.read(q)).kind).toBe('needs-cli');
  } finally {
    views.close();
    if (prev) config.setElanousConfigDir(prev, source); else config.resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
});
