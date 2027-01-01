// RELAY-OVERLAP-HANDOVER — real multi-process loopback simulation scenes (S1..S8).
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { policiesDir } from '../../kit/ops-values/reader.js';
import type { LLMMessage, LLMStreamEvent } from '../types';
import { _resetRelayClientForTest, makeHqRelayProvider, RelayFailure } from './client';
import { liveRelayPolicy } from './policy';
import { generationProof, provesGeneration, readAllPeers, writeCurrentGen, writePeerInfo } from './resident';

export const TOKEN = 'sim-relay-token-overlap-test';
export const children: ReturnType<typeof Bun.spawn>[] = [];
export const spawnedPids = new Set<number>();

export function cleanupRelayFixture() {
  for (const c of children) { try { c.kill('SIGKILL'); } catch {} }
  for (const pid of spawnedPids) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  children.length = 0; spawnedPids.clear();
}

export function freePort(): Promise<number> {
  const s = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('ok') });
  const port = s.port!;
  s.stop(true);
  return Promise.resolve(port);
}

export function makePack(dir: string, maxSessions = 2) { // 출처: #53159 RELAY-OVERLAP-HANDOVER test pack default capacity
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'catalog.yaml'), readFileSync(join(policiesDir(), 'llm/catalog.yaml'), 'utf8'));
  const turnTimeoutSec = liveRelayPolicy().policy.turnTimeoutSec;
  writeFileSync(
    join(dir, 'mix.yaml'),
    [
      'version: 1',
      'hq_relay:',
      '  enabled: true',
      '  order: [claude]',
      '  queue_wait_sec: 0',
      '  full_retry_sec: 1',
      `  turn_timeout_sec: ${turnTimeoutSec}`,
      '  tool_result_wait_sec: 30',
      '  cooldown_sec: 60',
      '  per_capsule_max: 2',
      '  backends:',
      '    claude:',
      '      route: claude-acp',
      '      payer: claude',
      `      max_sessions: ${maxSessions}`,
      '  spot_key:',
      '    backends: [claude]',
      '    ttl_ms: 3600000',
      '    notice: { max_bytes: 4096, per_min: 10, ask_ms: 1000, advice_ms: 1000 }',
    ].join('\n'),
  );
}

export function writeChildScript(dir: string): string {
  const scriptPath = join(dir, 'relay-child.ts');
  const serveMod = JSON.stringify(join(import.meta.dir, 'serve.ts'));
  const residentMod = JSON.stringify(join(import.meta.dir, 'resident.ts'));
  writeFileSync(
    scriptPath,
    `
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { startBrainRelay } from ${serveMod};
import { relayBuild } from ${residentMod};

const [portStr, genStr, standbyStr, legacyStr, overlapMaxStr, exitNowStr, takeConfirmStr] = process.argv.slice(2);
if (exitNowStr === '1') process.exit(1);

const port = Number(portStr);
const gen = Number(genStr);
const standby = standbyStr === '1';
const legacy = legacyStr === '1';
const overlapMaxMs = Number(overlapMaxStr) || 60_000;
const takeConfirmMs = Number(takeConfirmStr) || 5_000;
const stateDir = process.env.ELANOUS_STATE_DIR!;
const token = process.env.ELANOUS_BRAIN_RELAY_TOKEN!;

const lastUserText = (messages: any[]): string => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const c = messages[i]?.content;
    if (typeof c === 'string') return c;
  }
  return '';
};
const hasToolResult = (messages: any[]): boolean => {
  const last = messages[messages.length - 1];
  return Array.isArray(last?.content) && last.content.some((b: any) => b.type === 'tool_result');
};

if (legacy) {
  let running = 0;
  const start = { ...relayBuild(), pid: process.pid, startedAt: new Date().toISOString() };
  const srv = Bun.serve({
    port, hostname: '127.0.0.1', idleTimeout: 0,
    async fetch(req) {
      const u = new URL(req.url);
      if (req.method === 'GET' && u.pathname === '/v1/brain/relay/health') {
        return Response.json({ pid: start.pid, startedAt: start.startedAt, busy: running > 0 });
      }
      if (req.method === 'GET' && u.pathname === '/v1/brain/relay/status') {
        return Response.json({ pid: start.pid, slots: [{ running }] });
      }
      if (req.method === 'POST' && u.pathname === '/v1/brain/relay') {
        if (existsSync(stateDir + '/brain-relay/drain')) return new Response('draining', { status: 503 });
        running++;
        const body = await req.json() as any;
        const text = lastUserText(body.messages ?? []);
        const delayMatch = /STREAM:(\\d+)/.exec(text);
        const delayMs = delayMatch ? Number(delayMatch[1]) : 50;
        const enc = new TextEncoder();
        const stream = new ReadableStream({
          async start(ctrl) {
            ctrl.enqueue(enc.encode(JSON.stringify({ admitted: { backend: 'claude', ref: 'claude:sim', waitedMs: 0 } }) + '\\n'));
            await Bun.sleep(delayMs);
            ctrl.enqueue(enc.encode(JSON.stringify({ event: { type: 'text', delta: 'legacy-ok' } }) + '\\n'));
            ctrl.enqueue(enc.encode(JSON.stringify({ done: { usage: { inputTokens: 5, outputTokens: 2 }, ms: delayMs } }) + '\\n'));
            ctrl.close();
            running--;
          }
        });
        return new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } });
      }
      return new Response('not found', { status: 404 });
    }
  });
  const url = \`http://127.0.0.1:\${srv.port}\`;
  const { writeRelayUrl } = await import(${JSON.stringify(join(import.meta.dir, 'serve-facts.ts'))});
  writeRelayUrl(url, stateDir + '/brain-relay/url', process.pid, start);
  console.log(JSON.stringify({ url, handoverUrl: null, pid: process.pid, gen: 0 }));
  await new Promise(() => {});
}

const spotKey = (bearer: string) => {
  if (!bearer.startsWith('esk_')) return null;
  const ledgerPath = stateDir + '/spot-keys.json';
  if (!existsSync(ledgerPath)) return null;
  const sha = createHash('sha256').update(bearer).digest('hex');
  const rows = JSON.parse(readFileSync(ledgerPath, 'utf8')) as { sha: string; revoked?: boolean; backends: string[] }[];
  const found = rows.find(r => r.sha === sha && !r.revoked);
  return found ? { backends: found.backends } : null;
};

const s = await startBrainRelay({
  port,
  hostname: '127.0.0.1',
  allowLoopback: true,
  advertise: \`http://127.0.0.1:\${port}\`,
  token,
  gen,
  standby,
  overlapMaxMs,
  takeConfirmMs,
  peerHeartbeatMs: 100,
  spotKey,
  endSession: () => 1,
  onOverlapExit: () => { process.exit(0); },
  provider: () => ({
    name: 'sim-claude',
    defaultModel: 'claude:sim',
    available: () => true,
    async *chat() {},
    async *streamChat(messages: any[]) {
      const text = lastUserText(messages);
      if (text.includes('TOOL_TURN')) {
        if (!hasToolResult(messages)) {
          yield { type: 'tool_call', id: 'tc-1', name: 'RunShell', args: { command: 'echo ok' } };
          yield { type: 'finish', reason: 'tool_calls' };
          return;
        }
        yield { type: 'text', delta: \`g\${gen}:tool-done\` };
        yield { type: 'finish', reason: 'stop' };
        return;
      }
      const m = /STREAM:(\\d+)/.exec(text);
      const totalMs = m ? Number(m[1]) : 20;
      const steps = 4;
      for (let i = 0; i < steps; i++) {
        await Bun.sleep(Math.ceil(totalMs / steps));
        yield { type: 'text', delta: \`g\${gen}-\${i}:\` };
      }
      yield { type: 'text', delta: 'done' };
      yield { type: 'finish', reason: 'stop' };
    },
  }),
});

console.log(JSON.stringify({ url: s.url, handoverUrl: s.handoverUrl, pid: process.pid, gen: s.gen }));
await s.exited;
process.exit(0);
`,
  );
  return scriptPath;
}

interface SpawnedRelay {
  proc: ReturnType<typeof Bun.spawn>;
  url: string;
  handoverUrl: string | null;
  pid: number;
  gen: number;
}

export async function spawnRelay(
  env: Record<string, string>,
  scriptPath: string,
  o: { port: number; gen: number; standby?: boolean; legacy?: boolean; overlapMaxMs?: number; exitNow?: boolean; takeConfirmMs?: number },
): Promise<SpawnedRelay> {
  const proc = Bun.spawn(
    [
      process.execPath,
      scriptPath,
      String(o.port),
      String(o.gen),
      o.standby ? '1' : '0',
      o.legacy ? '1' : '0',
      String(o.overlapMaxMs ?? 60_000),
      o.exitNow ? '1' : '0',
      String(o.takeConfirmMs ?? 5_000),
    ],
    { env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' },
  );
  children.push(proc);
  spawnedPids.add(proc.pid);
  const reader = proc.stdout.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const res = await Promise.race([
      reader.read(),
      // Bound stdout read attempt by the child relay startup deadline.
      Bun.sleep(Math.max(10, deadline - Date.now())).then(() => null),
    ]);
    if (!res) break;
    if (res.done) break;
    buf += dec.decode(res.value, { stream: true });
    const nl = buf.indexOf('\n');
    if (nl >= 0) {
      reader.releaseLock();
      const line = buf.slice(0, nl).trim();
      const parsed = JSON.parse(line) as { url: string; handoverUrl: string | null; pid: number; gen: number };
      return { proc, ...parsed };
    }
  }
  reader.releaseLock();
  throw new Error(`child relay g${o.gen} failed to start`);
}

export async function runSwapInChild(
  env: Record<string, string>,
  scriptPath: string,
  o: {
    home: string;
    stateDir: string;
    port: number;
    failNew?: boolean;
    failTake?: boolean;
    legacyProc?: ReturnType<typeof Bun.spawn>;
    overlapMaxMs?: number;
    drainMs?: number;
    firstCut?: boolean;
    spySpawn?: boolean;
    secretBackend?: boolean;
    noToken?: boolean;
    failRestore?: boolean;
  },
): Promise<{ ok: boolean; detail: string; gen?: number; gapMs?: number; spawnedArgvs?: string[][]; spawnedPids?: number[]; breaches?: string[] }> {
  // Spawn the new relay process via swapRelay's startNew port in a helper or directly in-process?
  // We run swapRelay in a child bun process so the test event loop stays non-blocking for concurrent requests!
  const swapMod = JSON.stringify(join(import.meta.dir, 'swap.ts'));
  if (o.legacyProc) {
    const launchDir = join(o.home, 'Library/LaunchAgents');
    mkdirSync(launchDir, { recursive: true });
    writeFileSync(join(launchDir, 'com.elanous.brain-relay.plist'), '<plist/>');
  }
  const runner = join(o.home, `run-swap-${Date.now()}-${Math.random().toString(36).slice(2)}.ts`);
  writeFileSync(
    runner,
    `
import { spawnSync } from 'node:child_process';
import { swapRelay } from ${swapMod};

const pids: number[] = [];
const breaches: string[] = [];
const byGeneration = new Map<number, number>();
const argvs: string[][] = [];
const fixtureToken = process.env.ELANOUS_BRAIN_RELAY_TOKEN!;
${o.secretBackend || o.noToken ? `
delete process.env.ELANOUS_BRAIN_RELAY_TOKEN;
const secrets = await import(${JSON.stringify(join(import.meta.dir, '../../nexus/config/secrets/index.ts'))});
secrets.registerBackend({ id: 'file', get: async (id: string) => ${o.secretBackend ? "id === 'brain-relay' ? fixtureToken : undefined" : 'undefined'}, set: async () => {}, delete: async () => false, list: async () => [], isAvailable: async () => ({ ok: true }) });
` : ''}
const r = await swapRelay(
  { stateDir: ${JSON.stringify(o.stateDir)}, home: ${JSON.stringify(o.home)}, firstCut: ${o.firstCut === true} },
  {
    platform: 'darwin',
    breach: (detail: string) => breaches.push(detail),
    ${o.secretBackend || o.noToken ? '' : 'token: fixtureToken,'}
    ${o.drainMs !== undefined ? `drainMs: ${o.drainMs},` : ''}
    ${o.spySpawn ? `spawnSync: ((cmd: string, args: readonly string[] = [], opts?: any) => {
      argvs.push([cmd, ...(args ?? [])]);
      return (spawnSync as any)(cmd, args, opts);
    }) as typeof spawnSync,` : ''}
    ${o.failTake ? `postHandover: (u: string, path: string, tok: string) => {
      if (path === '/v1/brain/relay/handover/take') return { ok: false, status: 503, error: 'simulated take failure' };
      const r = spawnSync('curl', ['-q', '--noproxy', '*', '-sS', '-X', 'POST', '-K', '-', new URL(path, u).href], {
        input: 'header = "Authorization: Bearer ' + tok.replace(/[\\r\\n"\\\\]/g, '') + '"\\n',
        encoding: 'utf8',
        timeout: 10000,
      });
      return r.status === 0 ? JSON.parse(r.stdout) : { ok: false, error: r.stderr };
    },` : ''}
    startNew(gen) {
      const child = Bun.spawn(
        [${JSON.stringify(process.execPath)}, ${JSON.stringify(scriptPath)}, ${JSON.stringify(String(o.port))}, String(gen), ${o.legacyProc ? "'0'" : "'1'"}, '0', ${JSON.stringify(String(o.overlapMaxMs ?? 60_000))}, ${o.failNew ? "'1'" : "'0'"}],
        { env: { ...process.env, ELANOUS_BRAIN_RELAY_TOKEN: fixtureToken }, stdout: 'pipe', stderr: 'pipe', detached: true },
      );
      if (child.pid) pids.push(child.pid);
      if (child.pid) byGeneration.set(gen, child.pid);
      if (${o.failNew ? 'true' : 'false'}) {
        return { ok: false, detail: 'simulated startup failure' };
      }
      child.unref();
      return { ok: true };
    },
    stopGen(gen) {
      const pid = gen === 0 ? ${o.legacyProc ? o.legacyProc.pid : 0} : byGeneration.get(gen);
      if (pid) try { process.kill(pid, 'SIGTERM'); } catch {}
    },
    launchctl(args) {
      if (args[0] === 'bootstrap') {
        if (${o.failRestore ? 'true' : 'false'}) return { status: 1, stderr: 'simulated restore failure' };
        const child = Bun.spawn([${JSON.stringify(process.execPath)}, ${JSON.stringify(scriptPath)}, ${JSON.stringify(String(o.port))}, '0', '0', '1'], { env: { ...process.env, ELANOUS_BRAIN_RELAY_TOKEN: fixtureToken }, stdout: 'ignore', stderr: 'ignore', detached: true });
        if (child.pid) pids.push(child.pid);
        child.unref();
      }
      return { status: 0, stderr: '' };
    },
  },
);
console.log(JSON.stringify({ ...r, spawnedPids: pids, spawnedArgvs: argvs, breaches }));
`,
  );
  const res = Bun.spawn([process.execPath, runner], { env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' });
  const out = await new Response(res.stdout).text();
  await res.exited;
  const parsed = JSON.parse(out.trim().split('\n').at(-1)!) as {
    ok: boolean;
    detail: string;
    gen?: number;
    gapMs?: number;
    spawnedPids?: number[];
    spawnedArgvs?: string[][];
    breaches?: string[];
  };
  for (const pid of parsed.spawnedPids ?? []) spawnedPids.add(pid);
  return parsed;
}

export function makeEnv(caseDir: string, packDir: string) {
  return {
    ELANOUS_STATE_DIR: caseDir,
    ELANOUS_STATE_DIR_SOURCE: 'explicit',
    ELANOUS_CONFIG_DIR: caseDir,
    ELANOUS_BRAIN_RELAY_TOKEN: TOKEN,
    LLM_POLICY_PACK_DIR: packDir,
  };
}

export async function readStreamText(provider: ReturnType<typeof makeHqRelayProvider>, messages: LLMMessage[], sessionId?: string): Promise<string> {
  let out = '';
  for await (const e of provider.streamChat!(messages, { sessionId })) {
    if (e.type === 'text') out += e.delta;
  }
  return out;
}
