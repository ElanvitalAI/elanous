// GOAL-RELAY-OVERLAP-HANDOVER-PROOF-ON-HQ — Prove every row of RELAY-OVERLAP-HANDOVER on HQ through the shipped entries.
// Rows (expected values taken from the contract, not from code):
//   C1: The running brain relay answers until the new one has proved that it is healthy, and no moment passes without a relay
//   C2: The old relay leaves by itself when its own answers and waiting conversations have ended, and cuts none
//   C3: The hand-over door is reachable from this computer only, wants the key, and a key is sent only to a relay that proves it
//   E1: The new relay does not start, or cannot take the port -> fixed
//   E2: The process of a peer file is gone and another program has its port -> fixed
//   E3: The running relay is of a build that cannot hand over -> pinned
//   U1: The installed relay is changed once by hand and once by the guardian while bodies ask
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { _resetRelayClientForTest, makeHqRelayProvider, RelayFailure } from '../../../llm/brain-relay/client.js';
import { installRelayAgent, plistStateDir, relayBaseline, type InstallPorts } from '../../../llm/brain-relay/install.js';
import { generationProof, isHandoverUrl, provesGeneration, readAllPeers, relayBuild, writeCurrentGen, writePeerInfo } from '../../../llm/brain-relay/resident.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import { simkitPorts } from '../../simkit/isolation.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SIM_TOKEN = 'sim-relay-overlap-handover-hq-token';

function makePack(dir: string, maxSessions = 6): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'catalog.yaml'), readFileSync(join(policiesDir(), 'llm/catalog.yaml'), 'utf8'));
  writeFileSync(
    join(dir, 'mix.yaml'),
    [
      'version: 1',
      'hq_relay:',
      '  enabled: true',
      '  order: [claude]',
      '  queue_wait_sec: 0',
      '  full_retry_sec: 1',
      '  turn_timeout_sec: 30',
      '  tool_result_wait_sec: 30',
      '  cooldown_sec: 60',
      '  per_capsule_max: 4',
      '  backends:',
      '    claude:',
      '      route: claude-acp',
      '      payer: claude',
      `      max_sessions: ${maxSessions}`,
    ].join('\n'),
  );
}

function writeRelayChildScript(dir: string): string {
  const scriptPath = join(dir, 'relay-child.ts');
  const serveMod = JSON.stringify(join(import.meta.dir, '../../../llm/brain-relay/serve.ts'));
  const residentMod = JSON.stringify(join(import.meta.dir, '../../../llm/brain-relay/resident.ts'));
  const factsMod = JSON.stringify(join(import.meta.dir, '../../../llm/brain-relay/serve-facts.ts'));
  writeFileSync(
    scriptPath,
    `
import { existsSync } from 'node:fs';
import { startBrainRelay } from ${serveMod};
import { relayBuild } from ${residentMod};
import { writeRelayUrl } from ${factsMod};

const [portStr, genStr, standbyStr, legacyStr, overlapMaxStr, takeConfirmStr] = process.argv.slice(2);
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
        return Response.json({ pid: start.pid, startedAt: start.startedAt, busy: running > 0, running });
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
          },
        });
        return new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } });
      }
      return new Response('not found', { status: 404 });
    },
  });
  const url = \`http://127.0.0.1:\${srv.port}\`;
  writeRelayUrl(url, stateDir + '/brain-relay/url', process.pid, start);
  console.log(JSON.stringify({ url, handoverUrl: null, pid: process.pid, gen: 0 }));
  await new Promise(() => {});
}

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
  endSession: () => 1,
  onOverlapExit: () => { process.exit(0); },
  provider: () => ({
    name: 'sim-relay-provider',
    async *streamChat(messages: any[]) {
      const text = lastUserText(messages);
      if (hasToolResult(messages)) {
        yield { type: 'text', delta: \`g\${gen}:tool-done\` };
        yield { type: 'done', usage: { inputTokens: 5, outputTokens: 2 } };
        return;
      }
      if (text.includes('TOOL_TURN')) {
        yield { type: 'tool_call', id: 'tc-1', name: 'RunShell', args: { command: 'echo ok' } };
        yield { type: 'done', usage: { inputTokens: 5, outputTokens: 2 } };
        return;
      }
      const delayMatch = /STREAM:(\\d+)/.exec(text);
      const totalMs = delayMatch ? Number(delayMatch[1]) : 40;
      const step = Math.max(5, Math.floor(totalMs / 4));
      for (let i = 0; i < 4; i++) {
        await Bun.sleep(step);
        yield { type: 'text', delta: \`g\${gen}-\${i}:\` };
      }
      yield { type: 'text', delta: 'done' };
      yield { type: 'done', usage: { inputTokens: 10, outputTokens: 5 } };
    },
  }) as any,
});

console.log(JSON.stringify({ url: s.url, handoverUrl: s.handoverUrl, pid: process.pid, gen: s.gen }));
await s.exited;
`,
  );
  return scriptPath;
}

async function readStreamText(
  provider: ReturnType<typeof makeHqRelayProvider>,
  messages: { role: 'user' | 'assistant'; content: unknown }[],
  sessionId: string,
): Promise<string> {
  let out = '';
  for await (const ev of provider.streamChat!(messages as never, { sessionId })) {
    if (ev.type === 'text') out += ev.delta;
  }
  return out;
}

async function readFirstLine(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const dec = new TextDecoder();
  let buf = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const idx = buf.indexOf('\n');
      if (idx >= 0) return buf.slice(0, idx).trim();
    }
  } finally {
    reader.releaseLock();
  }
  return buf.trim();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-RELAY-OVERLAP-HANDOVER-PROOF-ON-HQ',
    title: 'Relay overlap handover proof on HQ through shipped entry',
    async run(ctx) {
      const spawnedProcs: ReturnType<typeof Bun.spawn>[] = [];
      const servers: ReturnType<typeof Bun.serve>[] = [];
      const assert = (cond: boolean, msg: string) => {
        if (!cond) throw new Error(msg);
      };

      try {
        _resetRelayClientForTest();
        const ports = simkitPorts();
        const mainPort = ports[0]!;
        const impostorPort = ports[1]!;
        const legacyPort = ports[2]!;

        const root = join(ctx.universeRoot, `relay-hq-s${ctx.seed}`);
        const home = join(root, 'home');
        const stateDir = join(root, 'state');
        const packDir = join(root, 'pack');
        const launchDir = join(home, 'Library', 'LaunchAgents');
        mkdirSync(launchDir, { recursive: true });
        makePack(packDir, 8);
        const script = writeRelayChildScript(root);

        const childEnv = {
          ...process.env,
          HOME: home,
          ELANOUS_STATE_DIR: stateDir,
          ELANOUS_STATE_DIR_SOURCE: 'explicit',
          ELANOUS_CONFIG_DIR: packDir,
          ELANOUS_BRAIN_RELAY_TOKEN: SIM_TOKEN,
        };

        const genProcs = new Map<number, { proc: ReturnType<typeof Bun.spawn>; handoverUrl: string | null; pid: number }>();
        const loadedLabels = new Set<string>();
        const spawnedArgvs: string[][] = [];

        const spawnChild = async (gen: number, opts: { port: number; standby: boolean; legacy?: boolean; overlapMaxMs?: number; takeConfirmMs?: number; stateDir?: string }) => {
          const targetStateDir = opts.stateDir ?? stateDir;
          const argv = [
            process.execPath,
            script,
            String(opts.port),
            String(gen),
            opts.standby ? '1' : '0',
            opts.legacy ? '1' : '0',
            String(opts.overlapMaxMs ?? 60_000),
            String(opts.takeConfirmMs ?? 5_000),
          ];
          spawnedArgvs.push(argv);
          const proc = Bun.spawn(argv, {
            env: { ...childEnv, ELANOUS_STATE_DIR: targetStateDir },
            stdout: 'pipe',
            stderr: 'pipe',
          });
          spawnedProcs.push(proc);
          const line = await Promise.race([
            readFirstLine(proc.stdout as ReadableStream<Uint8Array>),
            proc.exited.then(code => { throw new Error(`relay child g${gen} exited early (${code})`); }),
          ]);
          const info = JSON.parse(line) as { url: string; handoverUrl: string | null; pid: number; gen: number };
          genProcs.set(gen, { proc, handoverUrl: info.handoverUrl, pid: info.pid });
          loadedLabels.add(gen <= 0 ? 'com.elanous.brain-relay' : `com.elanous.brain-relay.g${gen}`);
          return { proc, ...info };
        };

        let failBootstrap = false;
        let failTake = false;
        const launchctlEvents: string[] = [];

        const makePorts = (port: number, extra: Partial<InstallPorts> = {}, targetStateDir = stateDir): InstallPorts => ({
          platform: 'darwin',
          uid: () => 501,
          token: SIM_TOKEN,
          breach: (detail) => { ctx.recorder.event('relay.breach', { detail }); },
          launchctl: (args) => {
            const cmd = args[0] ?? '';
            const target = args[1] ?? '';
            const label = target.includes('/') ? target.split('/').slice(2).join('/') : '';
            launchctlEvents.push(`${cmd}:${label || target}`);
            if (cmd === 'bootstrap') {
              if (failBootstrap) return { status: 5, stderr: 'Bootstrap failed: 5: Input/output error' };
              const plistPath = args[2] ?? '';
              const plistText = readFileSync(plistPath, 'utf8');
              assert(plistStateDir(plistText) === targetStateDir, `plist ELANOUS_STATE_DIR mismatch`);
              const gm = /\.g(\d+)\.plist$/.exec(plistPath);
              const gen = gm ? Number(gm[1]) : 0;
              const argv = [
                process.execPath,
                script,
                String(port),
                String(gen),
                gen > 0 ? '1' : '0',
                gen === 0 ? '1' : '0',
                '60000',
                '5000',
              ];
              spawnedArgvs.push(argv);
              const proc = Bun.spawn(argv, { env: { ...childEnv, ELANOUS_STATE_DIR: targetStateDir }, stdout: 'pipe', stderr: 'pipe' });
              spawnedProcs.push(proc);
              loadedLabels.add(label || `com.elanous.brain-relay.g${gen}`);
              // Note: launchctl bootstrap returns immediately while the child starts up and writes its peer file
              genProcs.set(gen, { proc, handoverUrl: null, pid: proc.pid });
              return { status: 0, stderr: '' };
            }
            if (cmd === 'bootout') {
              loadedLabels.delete(label);
              const gm = /\.g(\d+)$/.exec(label);
              const gen = gm ? Number(gm[1]) : 0;
              const entry = genProcs.get(gen);
              if (entry) {
                try { entry.proc.kill('SIGTERM'); } catch {}
              }
              return { status: 0, stderr: '' };
            }
            if (cmd === 'print') {
              if (!loadedLabels.has(label)) return { status: 113, stderr: 'Could not find service' };
              const gm = /\.g(\d+)$/.exec(label);
              const gen = gm ? Number(gm[1]) : 0;
              const entry = genProcs.get(gen);
              return {
                status: 0,
                stderr: '',
                stdout: [
                  `gui/501/${label} = {`,
                  `\tstate = running`,
                  ...(entry ? [`\tpid = ${entry.pid}`] : []),
                  '\tenvironment = {',
                  `\t\tELANOUS_STATE_DIR => ${targetStateDir}`,
                  '\t}',
                  '}',
                ].join('\n'),
              };
            }
            return { status: 0, stderr: '' };
          },
          ...extra,
        });

        const mainUrl = `http://127.0.0.1:${mainPort}`;
        const body = (capsule: string) => makeHqRelayProvider('claude', {
          url: () => mainUrl,
          token: () => SIM_TOKEN,
          capsuleBase: () => `${capsule}-s${ctx.seed}`,
          fallback: async () => null,
          mayPay: () => false,
          log: () => {},
        });

        // ── Seed gen 1 as initial resident relay ──
        writeCurrentGen(join(stateDir, 'brain-relay'), 1);
        const g1 = await spawnChild(1, { port: mainPort, standby: false });
        assert(Boolean(g1.handoverUrl), 'g1 must expose handoverUrl');

        // ── C1 + U1 (manual swap g1 -> g2) + C2 (old leaves by itself when answers & parked turns end) ──
        // Park a tool-waiting conversation on g1 (for C2)
        const parkedCalls: string[] = [];
        for await (const ev of body('cap-parked').streamChat!([{ role: 'user', content: 'TOOL_TURN' }], { sessionId: `park-${ctx.seed}` })) {
          if (ev.type === 'tool_call') parkedCalls.push(ev.id);
        }
        assert(parkedCalls.length === 1 && parkedCalls[0] === 'tc-1', `C2: expected parked tool_call tc-1, got ${parkedCalls.join(',')}`);

        // Start a long streaming answer on g1 (for C1 & C2)
        const longStreamP = readStreamText(body('cap-long'), [{ role: 'user', content: 'STREAM:800' }], `long-${ctx.seed}`);
        await Bun.sleep(100);

        // Manual swap g1 -> g2 through shipped entry installRelayAgent (same as `eln brain relay install --hq`)
        const manualSwapP = installRelayAgent({ stateDir, home, execPath: process.execPath, cliPath: script }, makePorts(mainPort));
        // Concurrent body request during the swap (must not fail)
        const gapStreamP = (async () => {
          await Bun.sleep(60);
          return readStreamText(body('cap-gap'), [{ role: 'user', content: 'STREAM:40' }], `gap-${ctx.seed}`);
        })();

        const [manualSwap, gapText] = await Promise.all([manualSwapP, gapStreamP]);
        assert(manualSwap.ok === true, `C1/U1 manual swap failed: ${manualSwap.detail}`);
        assert(manualSwap.gen === 2, `C1/U1 expected gen 2, got ${manualSwap.gen}`);
        assert(typeof manualSwap.gapMs === 'number' && manualSwap.gapMs < 1000, `C1 expected gapMs < 1000ms, got ${manualSwap.gapMs}`);
        assert(gapText.endsWith(':done'), `C1 gap request did not complete: ${gapText}`);

        // C2: while g2 is busy with its own request, g1 is still alive because longStream & parked session are open
        assert(g1.proc.exitCode === null, 'C2: old g1 exited prematurely before its answers/parked turns ended');
        const g2BusyP = readStreamText(body('cap-g2-busy'), [{ role: 'user', content: 'STREAM:1200' }], `g2busy-${ctx.seed}`);

        // Resume parked conversation via main port (now g2) -> proxied to g1
        const parkedDone = await readStreamText(
          body('cap-parked'),
          [
            { role: 'user', content: 'TOOL_TURN' },
            { role: 'assistant', content: [{ type: 'tool_use', id: 'tc-1', name: 'RunShell', input: { command: 'echo ok' } }] },
            { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tc-1', content: 'ok' }] },
          ],
          `park-${ctx.seed}`,
        );
        assert(parkedDone === 'g1:tool-done', `C2 parked conversation expected g1:tool-done, got ${parkedDone}`);

        const longText = await longStreamP;
        assert(longText === 'g1-0:g1-1:g1-2:g1-3:done', `C1/C2 long stream on g1 cut: ${longText}`);

        // Old g1 exits by itself with code 0 while g2's own busy answer continues uncut
        const g1Exit = await Promise.race([
          g1.proc.exited,
          Bun.sleep(5_000).then(() => -999),
        ]);
        assert(g1Exit === 0, `C2: old g1 did not exit by itself with 0 (got ${g1Exit})`);
        const g2BusyText = await g2BusyP;
        assert(g2BusyText === 'g2-0:g2-1:g2-2:g2-3:done', `C2: g2 busy answer was cut: ${g2BusyText}`);

        const factsAfterC2 = readFileSync(join(stateDir, 'brain-relay/resident.jsonl'), 'utf8');
        assert(factsAfterC2.includes('"event":"swap-done"'), 'C1: missing swap-done fact');
        assert(factsAfterC2.includes('"event":"handover-proxy"'), 'C2: missing handover-proxy fact');
        assert(factsAfterC2.includes('"event":"overlap-exit"'), 'C2: missing overlap-exit fact');
        ctx.recorder.event('relay.c1_c2', { gapMs: manualSwap.gapMs, g1Exit, ok: true });

        // ── C3: Handover door is loopback-only, wants key, and key is sent only to a relay that proves it ──
        const g2Peer = readAllPeers(join(stateDir, 'brain-relay')).find(p => p.gen === 2);
        assert(Boolean(g2Peer), 'C3: g2 peer info missing');
        const doorUrl = new URL(g2Peer!.handoverUrl);
        assert(doorUrl.hostname === '127.0.0.1' && isHandoverUrl(g2Peer!.handoverUrl), `C3: handoverUrl not loopback: ${g2Peer!.handoverUrl}`);

        const outsideAddrs = Object.values(networkInterfaces())
          .flat()
          .filter(a => a && a.family === 'IPv4' && !a.internal)
          .map(a => a!.address);
        for (const addr of outsideAddrs) {
          const outcome = await fetch(`http://${addr}:${doorUrl.port}/v1/brain/relay/health`, {
            signal: AbortSignal.timeout(1_500),
          }).then(() => 'answered', () => 'no-answer');
          assert(outcome === 'no-answer', `C3: handover door answered on non-loopback ${addr}`);
        }
        ctx.recorder.event('relay.c3.loopback_rule', {
          hostname: doorUrl.hostname,
          outsideInterfacesChecked: outsideAddrs.length,
        });

        const postDoor = (path: string, headers: Record<string, string> = {}) =>
          fetch(new URL(path, doorUrl), {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify({ capsule: 'c3', backend: 'claude', messages: [{ role: 'user', content: 'STREAM:20' }] }),
          }).then(r => r.status);
        for (const step of ['yield', 'take', 'confirm', 'resume']) {
          assert((await postDoor(`/v1/brain/relay/handover/${step}`)) === 401, `C3: ${step} without key must be 401`);
          assert((await postDoor(`/v1/brain/relay/handover/${step}`, { authorization: 'Bearer wrong' })) === 401, `C3: ${step} with wrong key must be 401`);
        }
        assert((await postDoor('/v1/brain/relay', { 'x-elanous-relay-peer': '127.0.0.1' })) === 401, 'C3: handover relay without key must be 401');
        assert((await postDoor('/v1/brain/relay', { authorization: `Bearer ${SIM_TOKEN}` })) === 403, 'C3: handover relay without peer header must be 403');
        assert((await postDoor('/v1/brain/relay/unknown', { authorization: `Bearer ${SIM_TOKEN}`, 'x-elanous-relay-peer': '127.0.0.1' })) === 404, 'C3: unknown handover path must be 404');

        // Proof check & non-loopback peer filtering
        const want = { pid: g2Peer!.pid, gen: 2 };
        const validProof = { ...want, proof: generationProof(SIM_TOKEN, 'nonce-1', want.pid, want.gen) };
        assert(provesGeneration(validProof, SIM_TOKEN, 'nonce-1', want) === true, 'C3: valid proof rejected');
        assert(provesGeneration(validProof, SIM_TOKEN, 'nonce-2', want) === false, 'C3: wrong nonce accepted');
        assert(provesGeneration(validProof, 'wrong-token', 'nonce-1', want) === false, 'C3: wrong token accepted');
        for (const argv of spawnedArgvs) {
          for (const arg of argv) assert(!arg.includes(SIM_TOKEN), 'C3: token leaked in child argv');
        }
        ctx.recorder.event('relay.c3.auth', { ok: true });

        // ── E1: New relay does not start, or cannot take the port -> fixed (old keeps serving) ──
        failBootstrap = true;
        let e1Clock = Date.now();
        const e1StartFail = await installRelayAgent(
          { stateDir, home, execPath: process.execPath, cliPath: script },
          makePorts(mainPort, { now: () => e1Clock, sleep: (ms) => { e1Clock += ms; } }),
        );
        failBootstrap = false;
        assert(e1StartFail.ok === false, 'E1a: expected failed startup to return ok: false');
        const ansAfterE1a = await readStreamText(body('cap-e1a'), [{ role: 'user', content: 'STREAM:20' }], `e1a-${ctx.seed}`);
        assert(ansAfterE1a === 'g2-0:g2-1:g2-2:g2-3:done', `E1a: g2 stopped serving after failed startup: ${ansAfterE1a}`);

        // A refused yield must not be treated as permission to take or confirm.
        let takeAfterRefusedYield = false;
        const refusedYield = await installRelayAgent(
          { stateDir, home, execPath: process.execPath, cliPath: script },
          makePorts(mainPort, {
            postHandover: (_url, path) => {
              if (path === '/v1/brain/relay/handover/take' || path === '/v1/brain/relay/handover/confirm') takeAfterRefusedYield = true;
              return { ok: false, error: 'yield refused' };
            },
          }),
        );
        assert(refusedYield.ok === false, 'E1: refused yield was reported as a successful swap');
        assert(takeAfterRefusedYield === false, 'E1: take or confirm was attempted after a refused yield');
        const afterRefusedYield = await readStreamText(body('cap-yield-refused'), [{ role: 'user', content: 'STREAM:20' }], `yield-refused-${ctx.seed}`);
        assert(afterRefusedYield === 'g2-0:g2-1:g2-2:g2-3:done', `E1: relay stopped after refused yield: ${afterRefusedYield}`);

        // E1b: new relay starts, but cannot take the main port -> old g2 resumes and serves
        const realPost = (await import('../../../llm/brain-relay/swap.js')).swapRelay;
        void realPost;
        failTake = true;
        const e1TakeFail = await installRelayAgent(
          { stateDir, home, execPath: process.execPath, cliPath: script },
          makePorts(mainPort, {
            postHandover: (handoverUrl, path, tok) => {
              if (failTake && path === '/v1/brain/relay/handover/take') {
                return { ok: false, error: 'EADDRINUSE simulated' };
              }
              const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
              const endpoint = new URL(path, handoverUrl);
              const r = spawnSync('curl', ['-q', '--noproxy', '*', '-sS', '-X', 'POST', '-K', '-', endpoint.href], {
                input: `header = "Authorization: Bearer ${tok}"\n`,
                encoding: 'utf8',
                timeout: 10_000,
              });
              return JSON.parse(String(r.stdout));
            },
          }),
        );
        failTake = false;
        assert(e1TakeFail.ok === false, 'E1b: expected failed take to return ok: false');
        const ansAfterE1b = await readStreamText(body('cap-e1b'), [{ role: 'user', content: 'STREAM:20' }], `e1b-${ctx.seed}`);
        assert(ansAfterE1b === 'g2-0:g2-1:g2-2:g2-3:done', `E1b: g2 did not resume after failed take: ${ansAfterE1b}`);
        ctx.recorder.event('relay.e1', { startFailed: true, takeFailed: true, oldStillServing: true });

        // ── E2: Process of peer file is gone and another program has its port -> fixed (no key sent) ──
        const impostorHeaders: (string | null)[] = [];
        const impostor = Bun.serve({
          port: impostorPort,
          hostname: '127.0.0.1',
          fetch(req) {
            impostorHeaders.push(req.headers.get('authorization'));
            return Response.json({ pid: process.pid, gen: 1, mainListening: true, proof: 'f'.repeat(64) });
          },
        });
        servers.push(impostor);

        const convId = createHash('sha256').update(`imp-${ctx.seed}`).digest('hex').slice(0, 10);
        writePeerInfo(join(stateDir, 'brain-relay'), {
          pid: process.pid,
          gen: 1,
          buildId: 'impostor-build',
          handoverUrl: `http://127.0.0.1:${impostor.port}`,
          startedAt: new Date().toISOString(),
          mainListening: false,
          running: 0,
          parkedKeys: [`relay:127.0.0.1/cap-imp#${convId}`],
          occupancy: { backend: {}, payer: {} },
          updatedAt: new Date().toISOString(),
        });
        const impResp = await fetch(`${mainUrl}/v1/brain/relay`, {
          method: 'POST',
          headers: { authorization: `Bearer ${SIM_TOKEN}`, 'content-type': 'application/json' },
          body: JSON.stringify({ capsule: 'cap-imp', conversation: convId, backend: 'claude', messages: [{ role: 'user', content: 'STREAM:20' }] }),
        });
        assert(impResp.status === 503, `E2: expected 503 for lost impostor peer, got ${impResp.status}`);
        const impBody = await impResp.json() as { error?: { code?: string; retryable?: boolean } };
        assert(impBody.error?.code === 'relay-session-lost' && impBody.error?.retryable === true, `E2: unexpected error body: ${JSON.stringify(impBody)}`);
        assert(impostorHeaders.length > 0 && impostorHeaders.every(h => h === null), 'E2: key was sent to impostor!');
        ctx.recorder.event('relay.e2', { probed: impostorHeaders.length, keysSent: impostorHeaders.filter(Boolean).length });

        // ── U1 (guardian): stale build detected by `relayBaseline`, replaced by `installRelayAgent({ drain: true })` while bodies ask ──
        const newBuild = { version: '9.9.9-sim', buildId: 'sim-guardian-next-build' };
        const baselineStale = relayBaseline(makePorts(mainPort, { installed: newBuild }), home, stateDir);
        assert(baselineStale.resident === false && baselineStale.detail.includes('stale'), `U1: guardian did not detect stale build: ${baselineStale.detail}`);

        const guardianBodyP = readStreamText(body('cap-guardian-body'), [{ role: 'user', content: 'STREAM:500' }], `gbody-${ctx.seed}`);
        await Bun.sleep(80);
        const guardianSwap = await installRelayAgent(
          { stateDir, home, drain: true, execPath: process.execPath, cliPath: script },
          makePorts(mainPort),
        );
        assert(guardianSwap.ok === true && guardianSwap.gen === 3, `U1 guardian swap failed: ${guardianSwap.detail}`);
        const guardianBodyText = await guardianBodyP;
        assert(guardianBodyText === 'g2-0:g2-1:g2-2:g2-3:done', `U1 guardian swap cut active body: ${guardianBodyText}`);

        const baselineCurrent = relayBaseline(makePorts(mainPort), home, stateDir);
        assert(baselineCurrent.resident === true, `U1: baseline after guardian swap not resident: ${baselineCurrent.detail}`);
        const g3Answer = await readStreamText(body('cap-g3'), [{ role: 'user', content: 'STREAM:20' }], `g3-${ctx.seed}`);
        assert(g3Answer === 'g3-0:g3-1:g3-2:g3-3:done', `U1: g3 did not answer after guardian swap: ${g3Answer}`);
        ctx.recorder.event('relay.u1.guardian', { gen: guardianSwap.gen, residentAfter: baselineCurrent.resident });

        // ── E3: Running relay is of a build that cannot hand over (legacy g0) -> pinned until explicit --first-cut ──
        const legacyRoot = join(root, 'legacy');
        const legacyHome = join(legacyRoot, 'home');
        const legacyState = join(legacyRoot, 'state');
        mkdirSync(join(legacyHome, 'Library', 'LaunchAgents'), { recursive: true });
        writeFileSync(join(legacyHome, 'Library', 'LaunchAgents', 'com.elanous.brain-relay.plist'), '<plist/>');
        const g0 = await spawnChild(0, { port: legacyPort, standby: false, legacy: true, stateDir: legacyState });
        const legacyUrl = `http://127.0.0.1:${legacyPort}`;
        const legacyProvider = makeHqRelayProvider('claude', {
          url: () => legacyUrl,
          token: () => SIM_TOKEN,
          capsuleBase: () => `cap-e3-s${ctx.seed}`,
          fallback: async () => null,
          mayPay: () => false,
          log: () => {},
        });

        const legacyInFlightP = readStreamText(legacyProvider, [{ role: 'user', content: 'STREAM:300' }], `e3-in-${ctx.seed}`);
        await Bun.sleep(60);

        // Automatic check without --first-cut keeps legacy g0 pinned/serving
        const autoAttempt = await installRelayAgent(
          { stateDir: legacyState, home: legacyHome, execPath: process.execPath, cliPath: script },
          makePorts(legacyPort, {}, legacyState),
        );
        assert(autoAttempt.ok === false && autoAttempt.detail.includes('first-cut'), `E3: expected refusal without first-cut, got ${JSON.stringify(autoAttempt)}`);
        assert((await legacyInFlightP) === 'legacy-ok', 'E3: legacy in-flight request was cut by automatic check');

        // Explicit --first-cut drains and migrates g0 -> g1
        const firstCutAttempt = await installRelayAgent(
          { stateDir: legacyState, home: legacyHome, firstCut: true, execPath: process.execPath, cliPath: script },
          makePorts(legacyPort, { drainMs: 400 }, legacyState),
        );
        assert(firstCutAttempt.ok === true && firstCutAttempt.gen === 1, `E3: explicit first-cut failed: ${firstCutAttempt.detail}`);
        const g1FromLegacy = await readStreamText(legacyProvider, [{ role: 'user', content: 'STREAM:20' }], `e3-after-${ctx.seed}`);
        assert(g1FromLegacy === 'g1-0:g1-1:g1-2:g1-3:done', `E3: g1 did not serve after first-cut: ${g1FromLegacy}`);
        const legacyFacts = readFileSync(join(legacyState, 'brain-relay/resident.jsonl'), 'utf8');
        assert(legacyFacts.includes('"event":"first-swap"'), 'E3: missing first-swap fact');
        void g0;
        ctx.recorder.event('relay.e3', { pinnedWithoutFirstCut: true, migratedWithFirstCut: true });

        ctx.recorder.event('simkit.metric', { tasks: 7, completed: 7, hints: 0, calls: 7 });
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        ctx.recorder.event('relay.fail', { error: msg });
        return simWorldFailure(msg, msg);
      } finally {
        _resetRelayClientForTest();
        for (const s of servers) {
          try { s.stop(true); } catch {}
        }
        for (const p of spawnedProcs) {
          try { p.kill('SIGKILL'); } catch {}
        }
      }
    },
  },
];
