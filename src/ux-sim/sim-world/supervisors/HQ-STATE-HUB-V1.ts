import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as config from '../../../elanous-config-dir.js';
import { homeTestInstanceRoot } from '../../../instance/resolve.js';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { liveHqGatePolicy } from '../../../kit/hq-query-gate/index.js';
import { createViews } from '../../../kit/hq-query-gate/views.js';
import { readAgents } from '../../../kit/supervisor-index/owners.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { add } from '../../../release-loop/feature-store.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

async function runHqStateHubV1(ctx: SimWorldScenarioContext) {
  const home = mkdtempSync(join(tmpdir().length > 60 ? '/tmp' : tmpdir(), `hub-s${ctx.seed}-`));
  const root = homeTestInstanceRoot(home);
  mkdirSync(join(root, 'els'), { recursive: true });
  mkdirSync(join(root, 'cos'));
  for (const a of readAgents(process.cwd())) {
    const dir = agentHome(root, a.id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'last-tick.json'), JSON.stringify({ at: new Date(Date.now() - 86400000).toISOString() }));
  }
  const feed = join(root, 'cos/intake.jsonl');
  writeFileSync(feed, '{"at":1}\n');
  const env: NodeJS.ProcessEnv = { HOME: home, PATH: process.env.PATH, NODE_ENV: 'test', ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_HQ_GATE_URL: '' };

  const host = Bun.spawn([process.execPath, '-e', `
    import { handleHqQuery } from './src/kit/hq-query-gate/serve.ts';
    import { elsSocketPath } from './src/els/protocol.ts';
    import { setElanousConfigDir } from './src/elanous-config-dir.ts';
    setElanousConfigDir(process.env.ELANOUS_STATE_DIR, 'flag');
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
    const side = ['side', 'ls', '--json'];
    const board = ['release', 'checklist', 'status'];
    const ask = (args: string[], fresh = false) => {
      const url = new URL('/hq/q', env.ELANOUS_HQ_GATE_URL);
      if (fresh) url.searchParams.set('fresh', '1');
      for (const arg of args) url.searchParams.append('a', arg);
      return fetch(url);
    };
    const run = (args: string[], off = '') => spawnElanousSync(['--config-dir', root, ...args], {
      stateDir: root, encoding: 'utf8', env: { ...env, ELANOUS_HQ_GATE_OFF: off },
    });

    // Warm the resident worker thread so cold module load under 5-seed parallel CPU load doesn't trip 4s freshWaitMs.
    for (let attempt = 0; attempt < 5; attempt++) {
      const warm = await ask(side);
      if (warm.status === 200) { await warm.body?.cancel(); break; }
      await warm.body?.cancel();
    }

    // C1: write commands refused (409), read views match direct CLI with asOf & source offsets
    for (const args of [['work', 'claim'], ['decisions', 'raise'], ['release', 'checklist', 'set']]) {
      const res = await ask(args);
      if (res.status !== 409) {
        return simWorldFailure(`C1: write command ${args.join(' ')} returned ${res.status}, expected 409`);
      }
    }
    const cliOutputs = new Map<string, { status: number | null; stdout: string }>();
    for (const args of [side, board]) {
      const requestStartedAt = Date.now();
      const res = await ask(args, true);
      const stdout = await res.text();
      const responseCompletedAt = Date.now();
      if (res.status !== 200) return simWorldFailure(`C1: hub ${args.join(' ')} returned ${res.status}: ${stdout}`);
      const asOfHeader = res.headers.get('x-eln-as-of');
      const asOf = asOfHeader === null ? NaN : Number(asOfHeader);
      if (!Number.isFinite(asOf) || asOf < requestStartedAt || asOf > responseCompletedAt) {
        return simWorldFailure(`U1: ${args.join(' ')} fresh asOf expected ${requestStartedAt}..${responseCompletedAt}, observed ${asOfHeader}`);
      }
      if (!res.headers.has('x-eln-as-of') || !res.headers.has('x-eln-source-offsets')) {
        return simWorldFailure(`C1: hub ${args.join(' ')} missing x-eln-as-of or x-eln-source-offsets`);
      }
      const cli = run(args, '1');
      if (cli.pid === 0) return simWorldFailure(`C1: direct CLI with ELANOUS_HQ_GATE_OFF=1 had pid=0`);
      if (cli.status !== Number(res.headers.get('x-eln-exit')) || cli.stdout !== stdout || cli.stderr !== '') {
        return simWorldFailure(`C1: hub/CLI parity mismatch for ${args.join(' ')}: status=${cli.status}/${res.headers.get('x-eln-exit')}`);
      }
      cliOutputs.set(args.join(' '), { status: cli.status, stdout: String(cli.stdout) });
    }
    ctx.recorder.event('hq-state-hub.c1-parity', { views: ['side', 'board'], ok: true });

    // U1 (storm): 200 internal spawnElanousSync calls use resident hub first (0 child spawns)
    let starts = 0;
    for (let i = 0; i < 200; i++) {
      const r = run(i % 2 ? side : board);
      if (r.pid) {
        starts++;
        return simWorldFailure(`U1: expected 0 child spawns under hub load, got child pid=${r.pid} on call ${i}`);
      }
      if (r.status !== 0) return simWorldFailure(`U1: storm call ${i} exited ${r.status}`);
    }
    ctx.recorder.event('hq-state-hub.u1-storm', { calls: 200, starts });

    // U1 (tail tracking + fresh): cos/intake.jsonl append + inode-preserving rewrite
    const bytesRead = async () => (await (await fetch(env.ELANOUS_HQ_GATE_URL + '/hq/q/stats')).json() as { model: Record<string, number> }).model['door.bytesRead'];
    const initial = await bytesRead();
    const before = JSON.parse(String(run(side).stdout)).organs[0].members.alive;
    const delta = JSON.stringify({ at: Date.now() }) + '\n';
    appendFileSync(feed, delta);
    await Bun.sleep(liveHqGatePolicy().tickMs);
    const afterAppendBytes = await bytesRead();
    const appendExpected = initial + Buffer.byteLength('{"at":1}\n') + Buffer.byteLength(delta);
    if (afterAppendBytes !== appendExpected) {
      return simWorldFailure(`U1: tail bytesRead=${afterAppendBytes}, expected ${appendExpected}`);
    }
    const after = run(side);
    const aliveAfter = JSON.parse(String(after.stdout)).organs[0].members.alive;
    if (aliveAfter !== before + 1) {
      return simWorldFailure(`U1: side ls alive=${aliveAfter}, expected ${before + 1}`);
    }

    const inode = statSync(feed).ino;
    const replacement = JSON.stringify({ at: 1, body: 'longer replacement event' }) + '\n';
    writeFileSync(feed, replacement);
    if (statSync(feed).ino !== inode) return simWorldFailure('U1: setup expected same inode on rewrite');
    const rewritten = await ask(side, true);
    if (rewritten.status !== 200) return simWorldFailure(`U1: fresh after rewrite returned ${rewritten.status}`);
    const cliAfterRewrite = run(side, '1');
    const rewrittenText = await rewritten.text();
    if (rewrittenText !== String(cliAfterRewrite.stdout)) {
      return simWorldFailure(`U1: expected fresh side ls to equal CLI, observed different output.\nhub=${JSON.stringify(rewrittenText)}\nCLI=${JSON.stringify(String(cliAfterRewrite.stdout))}`);
    }
    const afterRewriteBytes = await bytesRead();
    const rewriteExpected = appendExpected + Buffer.byteLength('{"at":1}\n' + delta) + Buffer.byteLength(replacement);
    if (afterRewriteBytes !== rewriteExpected) {
      return simWorldFailure(`U1: rewrite bytesRead=${afterRewriteBytes}, expected ${rewriteExpected}`);
    }
    ctx.recorder.event('hq-state-hub.u1-side-tail', { initial, afterAppendBytes, afterRewriteBytes, before, aliveAfter });

    // C1 guard: custom bin child and non-matching stateDir never use hub
    const count = async () => (await fetch(env.ELANOUS_HQ_GATE_URL + '/count')).json() as Promise<number>;
    const requestsBefore = await count();
    const bin = join(home, 'isolated.mjs');
    writeFileSync(bin, "console.log('isolated'); process.exit(23)");
    const child = spawnElanousSync(side, { bin, env, stateDir: root, encoding: 'utf8' });
    if (child.stdout !== 'isolated\n' || child.status !== 23) {
      return simWorldFailure(`C1: custom bin child returned status=${child.status} stdout=${JSON.stringify(child.stdout)}`);
    }
    const other = spawnElanousSync(board, { env, stateDir: join(home, 'other') });
    if (other.pid === 0) return simWorldFailure('C1: non-matching stateDir should not hit hub');
    if ((await count()) !== requestsBefore) return simWorldFailure('C1: custom bin or other stateDir hit hub');

    // E1: when resident hub is unavailable, side ls & checklist status fall back to spawn
    const boardBeforeStop = run(board);
    if (boardBeforeStop.pid !== 0) return simWorldFailure(`E1: expected board read via hub (pid=0), got pid=${boardBeforeStop.pid}`);
    host.kill('SIGUSR2');
    const stopped = await line();
    if (stopped !== 'stopped') return simWorldFailure(`E1: expected host stop ack, got ${JSON.stringify(stopped)}`);

    const sideFallback = run(side);
    if (sideFallback.pid === 0) return simWorldFailure('E1: side ls did not fall back to spawn when hub stopped');
    const sideFallbackJson = JSON.parse(String(sideFallback.stdout)) as { organs: Array<{ members: { alive: number } }> };
    const cliRewriteJson = JSON.parse(String(cliAfterRewrite.stdout)) as { organs: Array<{ members: { alive: number } }> };
    if (sideFallback.status !== cliAfterRewrite.status || sideFallbackJson.organs[0]?.members.alive !== cliRewriteJson.organs[0]?.members.alive) {
      return simWorldFailure(`E1: side ls fallback diverged from CLI (status=${sideFallback.status}/${cliAfterRewrite.status}, alive=${sideFallbackJson.organs[0]?.members.alive}/${cliRewriteJson.organs[0]?.members.alive})`);
    }
    const boardFallback = run(board);
    if (boardFallback.pid === 0) return simWorldFailure('E1: checklist status did not fall back to spawn when hub stopped');
    if (boardFallback.status !== boardBeforeStop.status || boardFallback.stdout !== boardBeforeStop.stdout) {
      return simWorldFailure(`E1: checklist status fallback diverged from hub (status=${boardFallback.status}/${boardBeforeStop.status})`);
    }
    ctx.recorder.event('hq-state-hub.e1-fallback', { sidePid: sideFallback.pid, boardPid: boardFallback.pid });

    // U1 (checklist-status view): incremental tail, asOf, fresh, LRU eviction, maxAgeMs
    const prev = config.getElanousConfigDirOverride();
    const source = config.getElanousConfigDirOverrideSource();
    const boardRoot = mkdtempSync(join('/tmp', `board-s${ctx.seed}-`));
    const policy = { ...liveHqGatePolicy(join(boardRoot, 'missing.yaml')) };
    if (!policy.queries.has('checklist-status')) return simWorldFailure('U1: checklist-status missing from liveHqGatePolicy');
    let now = Date.now();
    const views = createViews(() => policy, () => now);
    const q = { query: 'checklist-status', version: '0.0.1', json: true } as const;
    try {
      config.setElanousConfigDir(boardRoot, 'flag');
      for (const id of ['A', 'B']) {
        add(q.version, { id, title: id, updatedBy: 'sim', updatedAt: new Date(now).toISOString(), status: 'yellow' });
        const a = await views.read({ ...q, fresh: true });
        if (a.kind !== 'answered' || JSON.parse(a.stdout).items.at(-1).id !== id || typeof a.asOf !== 'number') {
          return simWorldFailure(`U1: checklist-status fresh read failed for ${id}: kind=${a.kind}`);
        }
      }
      if (views.stats.eventsRead !== 2) return simWorldFailure(`U1: expected eventsRead=2, got ${views.stats.eventsRead}`);
      const otherQ = { ...q, version: '0.0.2' };
      await views.read(otherQ);
      await views.read(q);
      policy.memoryBytes = 1024;
      if ((await views.read({ ...otherQ, fresh: true })).kind !== 'answered') return simWorldFailure('U1: expected answered after LRU eviction');
      if (views.stats.evictions !== 1) return simWorldFailure(`U1: expected evictions=1, got ${views.stats.evictions}`);
      policy.memoryBytes = liveHqGatePolicy().memoryBytes;
      await views.read(q);
      now += policy.maxAgeMs + 1;
      if ((await views.read(q)).kind !== 'needs-cli') return simWorldFailure('U1: expected needs-cli after maxAgeMs');
      ctx.recorder.event('hq-state-hub.u1-board-view', { eventsRead: views.stats.eventsRead, evictions: views.stats.evictions });
    } finally {
      views.close();
      if (prev) config.setElanousConfigDir(prev, source);
      else config.resetElanousConfigDir();
      rmSync(boardRoot, { recursive: true, force: true });
    }

    return { ok: true } as const;
  } finally {
    host.kill();
    await host.exited;
    rmSync(home, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HQ-STATE-HUB-V1',
    title: 'Resident HQ state hub serves side ls and checklist status first, tracks tail/asOf/fresh, and falls back to spawn',
    run: runHqStateHubV1,
  },
];
