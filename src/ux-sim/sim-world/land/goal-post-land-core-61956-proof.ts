// GOAL-POST-LAND-CORE-61956-PROOF — pwa start & CLI restart verify health on the restored runtime host.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { get } from 'node:http';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { runPwaStart } from '../../../cli/pwa-start.js';
import { setTestStateRoot } from '../../../nexus/paths.js';
import { simCli } from '../../in-process-cli.js';
import { simkitPorts } from '../../simkit/isolation.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const LOOPBACK_HOST = '127.0.0.1';
const PORT = 31416;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-61956-PROOF',
  title: 'PWA restart checks the restored LAN address',
  async run(ctx) {
    if (process.platform === 'linux' && !networkInterfaces().lo) {
      const devices = readFileSync('/proc/net/dev', 'utf8').trim().split('\n').slice(2);
      if (devices.length === 1 && devices[0]?.trim().startsWith('lo:')) {
        const up = spawnSync('ip', ['link', 'set', 'lo', 'up'], { encoding: 'utf8' });
        if (up.status !== 0) return simWorldFailure(`cannot enable isolated loopback: ${up.stderr || up.error}`, 'isolated networking required');
        spawnSync('ip', ['link', 'add', 'sim61956', 'type', 'dummy']);
        spawnSync('ip', ['addr', 'add', '192.0.2.56/32', 'dev', 'sim61956']);
        spawnSync('ip', ['link', 'set', 'sim61956', 'up']);
      }
    }
    const nic = Object.values(networkInterfaces()).flat().find(x => x && x.family === 'IPv4' && !x.internal)?.address;
    const host = nic ?? '127.0.0.2';
    const [port] = simkitPorts();
    if (!port) return simWorldFailure('isolated port missing', 'isolated port required');
    ctx.recorder.event('probe-interface', { host, actualNic: Boolean(nic) });
    const root = ctx.universeRoot;
    const state = join(root, 'existing');
    const staticDir = join(root, 'pwa');
    const runtime = join(state, 'nexus', 'runtime.json');
    const wrapper = join(root, 'terminal.mjs');
    mkdirSync(join(state, 'nexus'), { recursive: true });
    mkdirSync(staticDir, { recursive: true });
    writeFileSync(join(state, 'config.json'), JSON.stringify({ version: 1, llm: { provider: 'local', baseUrl: 'http://127.0.0.1:9', model: 'synthetic' }, global: { nexus: { pwa: { shareTailnet: 'disabled' } } }, tabs: {} }));
    writeFileSync(runtime, JSON.stringify({ pid: 99999999, startedAt: '2026-01-01T00:00:00Z', nexusVersion: '0.1', phase: 'stopped', httpHost: host }));
    writeFileSync(wrapper, `Object.defineProperty(process.stdin, 'isTTY', { value: true }); await import(${JSON.stringify(pathToFileURL(resolve(import.meta.dir, '../../../../bin/elanous.mjs')).href)});`);
    try {
      // Process startup includes loading the CLI and spawning the daemon. Its wall
      // time is not the readiness probe's 30-second deadline on a busy machine.
      const cli = await simCli(['nexus', 'run', '--no-watch', '--no-auto-build', '--no-auto-install', '--http-port', String(port), '--tool-cwd', root], {
        mode: 'spawn', entrypoint: wrapper, injectTestFlag: false, stateRoot: state, configRoot: state, cwd: root,
        allowPaths: [['nexus', 'run']], timeoutMs: 120000,
        env: { HOME: state, ELANOUS_CONFIG_DIR: state, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_NEXUS_DIR: join(state, 'nexus'), ELANOUS_PWA_STATIC_DIR: staticDir, ELANOUS_NEXUS_HTTP_HOST: undefined, ELANOUS_SIM_WORLD_ISOLATION: process.env.ELANOUS_SIM_WORLD_ISOLATION },
      });
      if (cli.exitCode !== 0) return simWorldFailure(`CLI restart failed (${cli.exitCode}): ${cli.stdout.slice(-3000)} ${cli.stderr.slice(-3000)}`.replaceAll('\n', ' | '), 'restored NIC restart must succeed');
      if (`${cli.stdout}\n${cli.stderr}`.includes('nexus did not respond on')) return simWorldFailure('CLI reported the 30-second health timeout', 'the readiness probe must succeed');
      const rt = JSON.parse(readFileSync(runtime, 'utf8')) as { httpHost?: string; pid?: number };
      if (!rt.pid || rt.pid === 99999999) return simWorldFailure(`daemon runtime unchanged: ${JSON.stringify(rt)}; CLI: ${cli.stdout.slice(-1500)} ${cli.stderr.slice(-500)}`, 'daemon must start');
      if (rt.httpHost !== host) return simWorldFailure(`runtime host ${rt.httpHost} differs from NIC ${host}`, 'runtime must retain NIC');
      const status = await new Promise<number | undefined>((resolveStatus, reject) => {
        const req = get({ host, port, path: '/v1/health', timeout: 3000 }, res => { res.resume(); resolveStatus(res.statusCode); });
        req.on('timeout', () => req.destroy(new Error('health timeout')));
        req.on('error', reject);
      });
      if (status !== 200) return simWorldFailure(`NIC health status ${status}`, 'NIC health must be 200');
      ctx.recorder.event('nic-health', { host, status, exitCode: cli.exitCode });
      // The old probe used 127.0.0.1 even though the daemon listens only on host.
      // Exercise that actual network request against the same synthetic runtime.
      const oldProbe = await new Promise<string>((resolveProbe) => {
        const req = get({ host: '127.0.0.1', port, path: '/v1/health', timeout: 3000 }, res => {
          res.resume(); resolveProbe(`HTTP ${res.statusCode}`);
        });
        req.on('timeout', () => req.destroy(new Error('health timeout')));
        req.on('error', err => resolveProbe((err as NodeJS.ErrnoException).code ?? err.message));
      });
      if (oldProbe !== 'ECONNREFUSED') return simWorldFailure(`old loopback probe: ${oldProbe}`, 'old loopback probe must fail on the NIC-only daemon');
      ctx.recorder.event('old-loopback-probe', { result: oldProbe });
      const unchanged = [
        { host: '127.0.0.1', url: 'http://127.0.0.1:43123/v1/health' },
        { host: '0.0.0.0', url: 'http://127.0.0.1:43123/v1/health' },
        { host: '::', url: 'http://[::1]:43123/v1/health' },
        { host: '::1', url: 'http://[::1]:43123/v1/health' },
      ];
      for (const input of unchanged) {
        const urls: string[] = [];
        const result = await runPwaStart({
          httpPort: 43123, httpHost: input.host, verifyListen: true,
          resolveDefaultHttpHostFn: () => '127.0.0.1',
          out: { log() {}, error() {} }, bgLaunchFn: async () => ({ exitCode: 0 }),
          readShareSwitchFn: () => 'disabled',
          fetchFn: (async (url: string | URL | Request) => { urls.push(String(url)); return new Response('', { status: 200 }); }) as typeof fetch,
        });
        if (result.exitCode !== 0 || urls.length !== 1 || urls[0] !== input.url) {
          return simWorldFailure(`unchanged input ${input.host}: exit ${result.exitCode}, probes ${urls.join(',')}`, 'existing host health checks must succeed at their literal addresses');
        }
      }
      let preflightUnmounts = 0;
      const preflightUrls: string[] = [];
      const preflight = await runPwaStart({
        httpPort: 43123, httpHost: '192.0.2.10', preflightStaleServe: true,
        out: { log() {}, error() {} }, bgLaunchFn: async () => ({ exitCode: 0 }),
        readShareSwitchFn: () => 'disabled',
        unmountServeFn: async () => { preflightUnmounts++; return { ok: true }; },
        fetchFn: (async (url: string | URL | Request) => {
          preflightUrls.push(String(url));
          if (String(url) !== 'http://192.0.2.10:43123/v1/health') throw new Error('wrong interface');
          return new Response('', { status: 200 });
        }) as typeof fetch,
      });
      if (preflight.exitCode !== 0 || preflightUnmounts !== 0 || preflightUrls.length !== 1 || preflightUrls[0] !== 'http://192.0.2.10:43123/v1/health') {
        return simWorldFailure('healthy LAN preflight was not preserved', 'preflight must probe the resolved LAN address before cleanup');
      }
      let disabledCalls = 0;
      const disabled = await runPwaStart({
        httpPort: 43123, httpHost: '127.0.0.1', verifyListen: false,
        resolveDefaultHttpHostFn: () => '127.0.0.1',
        out: { log() {}, error() {} }, bgLaunchFn: async () => ({ exitCode: 0 }),
        readShareSwitchFn: () => 'disabled',
        fetchFn: (async (_url: string | URL | Request): Promise<Response> => { disabledCalls++; throw new Error('unexpected probe'); }) as typeof fetch,
      });
      if (disabled.exitCode !== 0 || disabledCalls !== 0) return simWorldFailure('disabled readiness probe changed', 'disabled health verification must not probe');
      let time = 0;
      const urls: string[] = [];
      const wildcard = await runPwaStart({
        httpPort: 43123, httpHost: '0.0.0.0', verifyListen: true,
        out: { log() {}, error() {} }, bgLaunchFn: async () => ({ exitCode: 0 }),
        readShareSwitchFn: () => 'disabled', now: () => time,
        sleepFn: async ms => { time += ms; },
        fetchFn: (async (url: string | URL | Request) => {
          urls.push(String(url));
          return new Response('', { status: 503 });
        }) as typeof fetch,
      });
      if (wildcard.exitCode !== 1 || urls[0] !== 'http://127.0.0.1:43123/v1/health' || time !== 30000) {
        return simWorldFailure(`wildcard health failure changed: exit ${wildcard.exitCode}, url ${urls[0]}, time ${time}`, 'wildcard failure must retain loopback and timeout');
      }
    } finally {
      try { const rt = JSON.parse(readFileSync(runtime, 'utf8')) as { pid?: number }; if (rt.pid && rt.pid > 1 && rt.pid !== 99999999) process.kill(rt.pid, 'SIGINT'); } catch { /* already stopped */ }
    }

    const stateRoot = join(ctx.universeRoot, 'state');
    const configRoot = join(ctx.universeRoot, 'config');
    const runtimeDir = join(stateRoot, 'nexus');
    mkdirSync(runtimeDir, { recursive: true });
    writeFileSync(join(runtimeDir, 'runtime.json'), JSON.stringify({
      pid: 61956,
      startedAt: '2027-01-01T00:00:00.000Z',
      nexusVersion: '0.4.32',
      phase: 'ready',
      httpPort: PORT,
      httpHost: '192.168.1.44',
    }));
    const runtimeRecord = JSON.parse(readFileSync(join(runtimeDir, 'runtime.json'), 'utf8')) as { httpHost?: string };
    const recordedRuntimeHost = runtimeRecord.httpHost;

    const previousStateRoot = process.env.ELANOUS_STATE_DIR;
    setTestStateRoot(stateRoot);
    setElanousConfigDir(configRoot);
    const healthUrls: string[] = [];
    const launchHosts: string[] = [];
    let clockCalls = 0;
    const out = { log() {}, error() {} };
    const fetchFn = (async (input: RequestInfo | URL) => {
      const url = String(input);
      healthUrls.push(url);
      if (url === `http://${recordedRuntimeHost}:${PORT}/v1/health` || url === `http://${LOOPBACK_HOST}:${PORT}/v1/health`) {
        return new Response('{}', { status: 200 });
      }
      throw new Error(`unexpected health URL: ${url}`);
    }) as unknown as typeof fetch;
    const start = async (extra: { httpHost?: string } = {}) => {
      clockCalls = 0;
      const result = await runPwaStart({
        autoBuild: false,
        verifyListen: true,
        httpPort: PORT,
        ...extra,
        out,
        persistDefaultHttpHostFn: () => {},
        bgLaunchFn: async ({ forwardArgs }) => {
          const hostIndex = forwardArgs?.indexOf('--http-host') ?? -1;
          launchHosts.push(hostIndex >= 0 ? forwardArgs![hostIndex + 1]! : '');
          return { exitCode: 0, pid: 61956 };
        },
        fetchFn,
        sleepFn: async () => {},
        now: () => clockCalls++ < 2 ? 0 : 30_001,
        readShareSwitchFn: () => 'disabled',
        shareProbeFn: async () => ({ installed: false, alive: false }),
      });
      return result.exitCode;
    };

    try {
      const restoredRuntimeExit = await start();
      const explicitLoopbackExit = await start({ httpHost: LOOPBACK_HOST });
      const expectedLanUrl = `http://${recordedRuntimeHost}:${PORT}/v1/health`;
      const expectedLoopbackUrl = `http://${LOOPBACK_HOST}:${PORT}/v1/health`;
      const checks: Array<[boolean, string]> = [
        [recordedRuntimeHost === '192.168.1.44' && launchHosts[0] === recordedRuntimeHost && healthUrls[0] === expectedLanUrl,
          'U1: runPwaStart reads runtime.json and uses its recorded host'],
        [restoredRuntimeExit === 0, 'C1: restored runtime starts successfully'],
        [launchHosts[0] === recordedRuntimeHost, 'C1: restored LAN host is forwarded to the daemon'],
        [healthUrls[0] === expectedLanUrl, 'C1: health is checked at the recorded LAN host and fixture port'],
        [explicitLoopbackExit === 0 && launchHosts[1] === LOOPBACK_HOST && healthUrls[1] === expectedLoopbackUrl,
          'E1: explicit loopback input retains its prior result'],
      ];
      ctx.recorder.event('pwa-start-runtime-health', {
        restoredRuntimeExit,
        explicitLoopbackExit,
        launchHosts,
        healthUrls,
        runtimeHost: recordedRuntimeHost,
      });
      const failed = checks.find(([ok]) => !ok);
      if (failed) return simWorldFailure(`literal check failed: ${failed[1]}`, failed[1]);
      return { ok: true };
    } finally {
      setTestStateRoot(null);
      resetElanousConfigDir();
      if (previousStateRoot === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previousStateRoot;
    }
  },
}];
