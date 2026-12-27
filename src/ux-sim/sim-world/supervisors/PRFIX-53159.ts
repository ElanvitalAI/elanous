// PRFIX-53159 — verify all 3 review findings from real entrances:
//   1. uninstallRelayAgent removes current (g2) + draining (g1) generations and their plists.
//   2. relayAgentResident without expectStateDir finds current generation (g1/g2) instead of hardcoding g0.
//   3. startBrainRelay starts standby on legacy g0 -> g1 using real relayAgentSpec args (--gen 1, no --standby).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import {
  BRAIN_RELAY_LABEL,
  genLabel,
  installRelayAgent,
  relayAgentResident,
  relayAgentSpec,
  renderRelayAgentPlist,
  relayBaseline,
  swapRelay,
  uninstallRelayAgent,
  type InstallPorts,
} from '../../../llm/brain-relay/install.js';
import { relayBuild, writePeerInfo } from '../../../llm/brain-relay/resident.js';
import { makeHqRelayProvider, _resetRelayClientForTest } from '../../../llm/brain-relay/client.js';

const TOKEN = 'prfix-53159-sim-token';

function freePort(): number {
  const s = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('ok') });
  const port = s.port!;
  s.stop(true);
  return port;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PRFIX-53159',
  title: 'Brain relay generation uninstall, optionless resident lookup, and g0->g1 standby with relayAgentSpec args',
  async run(ctx) {
    const fail = (step: string, diff: string) => {
      ctx.recorder.event('prfix-53159.fail', { step, diff });
      return { ok: false, diff: `${step}: ${diff}` };
    };

    // ── Findings 1 & 2: real LaunchAgents dir on disk + mocked launchctl ──
    const home = join(ctx.universeRoot, 'home');
    const stateDir = join(home, '.elanous-hqstate');
    const launchDir = join(home, 'Library', 'LaunchAgents');
    mkdirSync(launchDir, { recursive: true });

    const loaded = new Set<string>();
    const printed: string[] = [];
    writeFileSync(join(launchDir, `${genLabel(0)}.plist`), renderRelayAgentPlist(relayAgentSpec({ home, stateDir, execPath: '/b/bun', cliPath: '/i/e.mjs' })));
    let nowMs = 1_700_000_000_000;
    const ports: InstallPorts = {
      platform: 'darwin',
      token: TOKEN,
      uid: () => 501,
      now: () => nowMs,
      sleep: (ms) => { nowMs += ms; },
      breach: () => {},
      probe: () => ({ ...relayBuild(), pid: 999999, busy: false, startedAt: new Date(nowMs).toISOString() }),
      probeHandover: () => ({
        pid: process.ppid,
        gen: 1,
        buildId: relayBuild().buildId,
        startedAt: new Date(nowMs).toISOString(),
        mainListening: false,
        busy: false,
      }),
      postHandover: () => ({ ok: true, url: 'http://127.0.0.1:7841', bindMs: 1 }),
      launchctl: (args) => {
        const cmd = args[0];
        const target = args[1] ?? '';
        const label = target.includes('/') ? target.split('/').slice(2).join('/') : '';
        if (cmd === 'bootstrap') {
          const plistPath = args[2] ?? '';
          const m = /([^/]+)\.plist$/.exec(plistPath);
          if (m) {
            loaded.add(m[1]!);
            const gm = /\.g(\d+)$/.exec(m[1]!);
            const gen = gm ? Number(gm[1]) : 0;
            writePeerInfo(join(stateDir, 'brain-relay'), {
              pid: gen === 1 ? process.ppid : process.pid,
              gen,
              buildId: relayBuild().buildId,
              handoverUrl: `http://127.0.0.1:${19000 + gen}`,
              startedAt: new Date(nowMs).toISOString(),
              mainListening: false,
              running: 0,
              parkedKeys: [],
              occupancy: { backend: {}, payer: {} },
              updatedAt: new Date(nowMs).toISOString(),
            });
          }
          return { status: 0, stderr: '' };
        }
        if (cmd === 'bootout') {
          loaded.delete(label);
          return { status: 0, stderr: '' };
        }
        if (cmd === 'print') {
          printed.push(label);
          if (!loaded.has(label)) return { status: 113, stderr: 'Could not find service' };
          return {
            status: 0,
            stderr: '',
            stdout: [
              `gui/501/${label} = {`,
              `\tstate = ${label === genLabel(1) ? 'waiting' : 'running'}`,
              '\tenvironment = {',
              `\t\tELANOUS_STATE_DIR => ${stateDir}`,
              '\t}',
              '}',
            ].join('\n'),
          };
        }
        return { status: 0, stderr: '' };
      },
    };

    // Simulate g1 draining + g2 current installed on disk & loaded in launchd
    const inst1 = await installRelayAgent({ firstCut: true, stateDir, home, execPath: '/b/bun', cliPath: '/i/e.mjs' }, ports);
    if (!inst1.ok) return fail('install-g1', inst1.detail);
    // Re-add g1 as draining while swapping to g2
    const inst2 = await installRelayAgent({ stateDir, home, execPath: '/b/bun', cliPath: '/i/e.mjs' }, {
      ...ports,
      probeHandover: () => ({
        pid: process.pid,
        gen: 2,
        buildId: relayBuild().buildId,
        startedAt: new Date(nowMs).toISOString(),
        mainListening: false,
        busy: false,
      }),
    });
    if (!inst2.ok) return fail('install-g2', inst2.detail);
    loaded.add(genLabel(1)); // g1 is still draining

    const g1Plist = join(launchDir, `${genLabel(1)}.plist`);
    const g2Plist = join(launchDir, `${genLabel(2)}.plist`);
    if (!existsSync(g1Plist) || !existsSync(g2Plist)) {
      return fail('setup-plists', `expected both g1 and g2 plists on disk`);
    }

    // Finding 2: optionless `brain relay resident` (no expectStateDir) must find current gen (g2)
    const resNoOpt = relayAgentResident(ports, home);
    if (!resNoOpt.resident) {
      return fail('finding-2-optionless-resident', `expected resident=true without expectStateDir, got: ${resNoOpt.detail}`);
    }
    if (printed.at(-1) !== genLabel(2) || resNoOpt.detail !== 'loaded · state running') {
      return fail('finding-2-current-generation', `expected g2 running, observed ${printed.at(-1)}: ${resNoOpt.detail}`);
    }
    const baseNoOpt = relayBaseline(ports, home);
    if (!baseNoOpt.resident) {
      return fail('finding-2-optionless-baseline', `expected relayBaseline resident=true without stateDir, got: ${baseNoOpt.detail}`);
    }

    // Finding 1: `brain relay uninstall` must stop & remove BOTH current (g2) and draining (g1) generations
    const uninst = uninstallRelayAgent(ports, home);
    if (!uninst.ok) {
      return fail('finding-1-uninstall', `uninstallRelayAgent failed: ${uninst.detail}`);
    }
    if (loaded.has(genLabel(1)) || loaded.has(genLabel(2)) || loaded.has(BRAIN_RELAY_LABEL)) {
      return fail('finding-1-still-loaded', `generations still loaded after uninstall: ${[...loaded].join(', ')}`);
    }
    if (existsSync(g1Plist) || existsSync(g2Plist)) {
      return fail('finding-1-plist-left', `plists left on disk: g1=${existsSync(g1Plist)} g2=${existsSync(g2Plist)}`);
    }

    // ── Finding 3: legacy g0 -> g1 swap using real relayAgentSpec args (--gen 1, no --standby) ──
    _resetRelayClientForTest();
    const s3Dir = join(ctx.universeRoot, 'legacy-swap');
    const s3Home = join(s3Dir, 'home');
    const s3State = join(s3Dir, 'state');
    const s3Pack = join(s3Dir, 'pack');
    mkdirSync(s3Home, { recursive: true });
    mkdirSync(s3State, { recursive: true });
    mkdirSync(s3Pack, { recursive: true });
    mkdirSync(join(s3Home, 'Library/LaunchAgents'), { recursive: true });
    writeFileSync(join(s3Home, 'Library/LaunchAgents', `${genLabel(0)}.plist`), renderRelayAgentPlist(relayAgentSpec({ home: s3Home, stateDir: s3State, execPath: process.execPath, cliPath: 'sim' })));
    writeFileSync(join(s3Pack, 'catalog.yaml'), readFileSync(join(process.cwd(), 'graphs/policies/llm/catalog.yaml'), 'utf8'));
    writeFileSync(join(s3Pack, 'mix.yaml'), [
      'version: 1',
      'hq_relay:',
      '  enabled: true',
      '  order: [claude]',
      '  queue_wait_sec: 0',
      '  full_retry_sec: 1',
      '  turn_timeout_sec: 10',
      '  tool_result_wait_sec: 10',
      '  cooldown_sec: 60',
      '  per_capsule_max: 2',
      '  backends:',
      '    claude: { route: claude-acp, payer: claude, max_sessions: 4 }',
    ].join('\n'));

    const port = freePort();
    const g0Script = join(s3Dir, 'g0-legacy.ts');
    const serveFactsMod = JSON.stringify(join(process.cwd(), 'src/llm/brain-relay/serve-facts.ts'));
    const residentMod = JSON.stringify(join(process.cwd(), 'src/llm/brain-relay/resident.ts'));
    writeFileSync(g0Script, `
import { relayBuild } from ${residentMod};
import { writeRelayUrl } from ${serveFactsMod};
const port = Number(process.argv[2]);
const stateDir = process.env.ELANOUS_STATE_DIR!;
const start0 = { ...relayBuild(), pid: process.pid, startedAt: new Date().toISOString() };
const srv = Bun.serve({
  port,
  hostname: '127.0.0.1',
  fetch(req) {
    const u = new URL(req.url);
    if (req.method === 'GET' && u.pathname === '/v1/brain/relay/health') {
      return Response.json({ pid: start0.pid, startedAt: start0.startedAt, busy: false });
    }
    return new Response('g0', { status: 200 });
  },
});
writeRelayUrl(\`http://127.0.0.1:\${srv.port}\`, stateDir + '/brain-relay/url', process.pid, start0);
console.log(JSON.stringify({ pid: process.pid, port: srv.port }));
await new Promise(() => {});
`);
    const g0Proc = Bun.spawn([process.execPath, g0Script, String(port)], {
      env: { ...process.env, ELANOUS_STATE_DIR: s3State, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: s3State },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const g0Reader = g0Proc.stdout.getReader();
    await g0Reader.read();
    g0Reader.releaseLock();

    const spec = relayAgentSpec({
      home: s3Home,
      stateDir: s3State,
      execPath: process.execPath,
      cliPath: join(process.cwd(), 'bin/elanous.mjs'),
      gen: 1,
    });
    // Verify real relayAgentSpec passes --gen 1 and does NOT pass --standby
    if (!spec.programArguments.includes('--gen') || spec.programArguments.includes('--standby')) {
      g0Proc.kill('SIGKILL');
      return fail('finding-3-spec-args', `unexpected relayAgentSpec args: ${spec.programArguments.join(' ')}`);
    }

    const genIdx = spec.programArguments.indexOf('--gen');
    const parsedGen = Number(spec.programArguments[genIdx + 1]);
    const childScript = join(s3Dir, 'g1-real-args.ts');
    const serveMod = JSON.stringify(join(process.cwd(), 'src/llm/brain-relay/serve.ts'));
    writeFileSync(childScript, `
import { startBrainRelay } from ${serveMod};
const genArg = Number(process.argv[2]);
const port = Number(process.argv[3]);
const s = await startBrainRelay({
  port,
  hostname: '127.0.0.1',
  allowLoopback: true,
  advertise: \`http://127.0.0.1:\${port}\`,
  token: ${JSON.stringify(TOKEN)},
  gen: genArg,
  peerHeartbeatMs: 100,
  provider: () => ({
    name: 'sim-claude',
    defaultModel: 'claude:sim',
    available: () => true,
    async *chat() {},
    async *streamChat() {
      yield { type: 'text', delta: 'g1-from-spec-ok' };
      yield { type: 'finish', reason: 'stop' };
    },
  }),
});
console.log(JSON.stringify({ handoverUrl: s.handoverUrl, gen: s.gen }));
await s.exited;
`);

    let g1Proc: ReturnType<typeof Bun.spawn> | null = null;
    try {
      mkdirSync(join(s3Home, 'Library/LaunchAgents'), { recursive: true });
      writeFileSync(join(s3Home, 'Library/LaunchAgents', `${genLabel(0)}.plist`), renderRelayAgentPlist(relayAgentSpec({ home: s3Home, stateDir: s3State, execPath: '/b/bun', cliPath: '/i/e.mjs' })));
      const swapRes = await swapRelay(
        { stateDir: s3State, home: s3Home, firstCut: true },
        {
          platform: 'darwin',
          token: TOKEN,
          startNew() {
            g1Proc = Bun.spawn([process.execPath, childScript, String(parsedGen), String(port)], {
              env: {
                ...process.env,
                ELANOUS_STATE_DIR: s3State,
                ELANOUS_STATE_DIR_SOURCE: 'explicit',
                ELANOUS_CONFIG_DIR: s3State,
                ELANOUS_BRAIN_RELAY_TOKEN: TOKEN,
                LLM_POLICY_PACK_DIR: s3Pack,
              },
              stdout: 'pipe',
              stderr: 'pipe',
            });
            return { ok: true };
          },
          stopGen(gen) {
            if (gen === 0) {
              try { process.kill(g0Proc.pid, 'SIGKILL'); } catch { /* exited */ }
            }
          },
        },
      );
      if (!swapRes.ok || swapRes.gen !== 1) {
        return fail('finding-3-swap', `legacy g0->g1 swap with real relayAgentSpec args failed: ${swapRes.detail}`);
      }

      // Verify g1 is now serving on the main port
      const p = makeHqRelayProvider('claude', {
        url: () => `http://127.0.0.1:${port}`,
        token: () => TOKEN,
        capsuleBase: () => 'cap-prfix-53159',
        fallback: async () => null,
        mayPay: () => false,
        log: () => {},
      });
      let text = '';
      for await (const e of p.streamChat!([{ role: 'user', content: 'hi' }], { sessionId: 'prfix-53159-s3' })) {
        if (e.type === 'text') text += e.delta;
      }
      if (text !== 'g1-from-spec-ok') {
        return fail('finding-3-serve', `expected g1-from-spec-ok, got ${JSON.stringify(text)}`);
      }
    } finally {
      try { g0Proc.kill('SIGKILL'); } catch { /* exited */ }
      try { (g1Proc as ReturnType<typeof Bun.spawn> | null)?.kill('SIGKILL'); } catch { /* exited */ }
    }

    return { ok: true };
  },
}];
