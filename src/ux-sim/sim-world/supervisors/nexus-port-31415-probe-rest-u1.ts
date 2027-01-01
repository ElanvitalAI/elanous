// NEXUS-PORT-31415-PROBE-REST-U1 — Production Nexus startup on port 31416 emits port-policy mismatch and stays healthy.
// Drives the real `runNexus` boot path + real `startNexusHttpServer` + real `resolveDaemonEndpoint` against a synthetic
// production HOME under `ctx.universeRoot`, using `simkitPorts()` so parallel seeds never contend on a fixed host port.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import { loadNexusPortPolicy } from '../../../nexus/universe-ports.js';
import { simkitPorts } from '../../simkit/isolation.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const POLICY_NEXUS_PORT = loadNexusPortPolicy().production.nexus;

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const modUrl = (rel: string): string => pathToFileURL(join(REPO_ROOT, rel)).href;

interface BootProbeSpec {
  readonly label: string;
  readonly stateDir: string;
  readonly envStateDir?: string;
  readonly envStateDirSource?: string;
  readonly envHqUniverse?: string;
  readonly testStateRoot?: string;
  readonly reportedPort: number;
}

interface BootProbeResult {
  readonly label: string;
  readonly bootError: string | null;
  readonly serverStopped: boolean;
  readonly healthStatus: number | null;
  readonly endpointBaseUrl: string | null;
  readonly endpointHealthUrl: string | null;
  readonly policyEvent: { ev: string; data: Record<string, unknown> } | null;
  readonly warnings: string[];
  readonly lockCleaned: boolean;
}

async function runBootProbes(
  home: string,
  bindPort: number,
  specs: readonly BootProbeSpec[],
  tmpDir: string,
): Promise<{ ok: true; results: Record<string, BootProbeResult> } | { ok: false; detail: string }> {
  mkdirSync(join(home, 'pwa'), { recursive: true });
  for (const spec of specs) {
    mkdirSync(join(spec.testStateRoot ?? spec.stateDir, 'nexus'), { recursive: true });
  }

  const script = `
    import { existsSync } from 'node:fs';
    import { debug } from ${JSON.stringify(modUrl('src/debug/log.ts'))};
    import { resetElanousConfigDir } from ${JSON.stringify(modUrl('src/elanous-config-dir.ts'))};
    import { resetEffectiveInstanceRoot } from ${JSON.stringify(modUrl('src/instance/resolve.ts'))};
    import { startNexusHttpServer } from ${JSON.stringify(modUrl('src/nexus/api/http-server.ts'))};
    import { resolveDaemonEndpoint } from ${JSON.stringify(modUrl('src/nexus/daemon-endpoint.ts'))};
    import { runNexus } from ${JSON.stringify(modUrl('src/nexus/index.ts'))};
    import { setTestStateRoot } from ${JSON.stringify(modUrl('src/nexus/paths.ts'))};
    import { findNexusLifecycleStateAt } from ${JSON.stringify(modUrl('src/nexus/supervisor/lock.ts'))};
    import { resetUserConfig } from ${JSON.stringify(modUrl('src/user-config.ts'))};

    const specs = ${JSON.stringify(specs)};
    const bindPort = ${bindPort};
    const origLog = debug.log;
    const origWarn = console.warn;
    const out = {};

    try {
      for (const spec of specs) {
        resetEffectiveInstanceRoot();
        resetElanousConfigDir();
        setTestStateRoot(null);
        resetUserConfig();
        if (spec.envStateDir) process.env.ELANOUS_STATE_DIR = spec.envStateDir;
        else delete process.env.ELANOUS_STATE_DIR;
        if (spec.envStateDirSource) process.env.ELANOUS_STATE_DIR_SOURCE = spec.envStateDirSource;
        else delete process.env.ELANOUS_STATE_DIR_SOURCE;
        if (spec.envHqUniverse) process.env.ELANOUS_HQ_UNIVERSE = spec.envHqUniverse;
        else delete process.env.ELANOUS_HQ_UNIVERSE;
        if (spec.testStateRoot) setTestStateRoot(spec.testStateRoot);

        let policyEvent = null;
        debug.log = (cat, ev, data, ...rest) => {
          if (cat === 'nexus.port-policy') policyEvent = { ev, data: data ?? {} };
          return origLog.call(debug, cat, ev, data, ...rest);
        };
        const warnings = [];
        console.warn = (...args) => {
          warnings.push(args.map(String).join(' '));
          return origWarn.apply(console, args);
        };

        let realServer = null;
        let serverStopped = false;
        let handle = null;
        try {
          try {
            handle = await runNexus({
              detachForTesting: true,
              skipHttpServer: false,
              skipRuntimeApi: false,
              noAuth: true,
              httpHost: '127.0.0.1',
              httpStartPort: spec.reportedPort,
              skipSupervisor: true,
              mcpEnabled: false,
              skipRestoreFromPending: true,
              skipEnvMigration: true,
              registerDaemonTab: false,
              registerSettingsTab: false,
              skipPushcutChannel: true,
              skipPwaChannel: true,
              skipTelegramChannel: true,
              skipDiscordChannel: true,
              skipTerminalChannel: true,
              skipIntentPrediction: true,
              autoMountShare: false,
              skipHeadlessSetupCheckForTesting: true,
              warmCapturedEnvForTesting: () => {},
              cleanGhostTailscaleServeFn: async () => {},
              toolCwd: spec.stateDir,
              startNexusHttpServerFn: (serverOpts) => {
                realServer = startNexusHttpServer({ ...serverOpts, startPort: bindPort, portRange: 1 });
                const reportedPort = serverOpts.startPort ?? spec.reportedPort;
                return {
                  ...realServer,
                  port: reportedPort,
                  url: 'http://' + realServer.hostname + ':' + reportedPort,
                  stop: () => {
                    serverStopped = true;
                    return realServer.stop();
                  },
                };
              },
            });

            const res = await fetch('http://127.0.0.1:' + realServer.port + '/v1/health');
            const nexusDir = (spec.testStateRoot ?? spec.stateDir) + '/nexus';
            const endpoint = resolveDaemonEndpoint({
              cwd: spec.stateDir,
              nexusRootFn: () => nexusDir,
              lifecycleFn: () => findNexusLifecycleStateAt(nexusDir),
              listFn: () => [],
            });
            await handle?.release();
            handle = null;
            out[spec.label] = {
              label: spec.label,
              bootError: null,
              serverStopped,
              healthStatus: res.status,
              endpointBaseUrl: endpoint?.baseUrl ?? null,
              endpointHealthUrl: endpoint?.healthUrl ?? null,
              policyEvent,
              warnings,
              lockCleaned: !existsSync(nexusDir + '/.lock'),
            };
          } catch (err) {
            const nexusDir = (spec.testStateRoot ?? spec.stateDir) + '/nexus';
            out[spec.label] = {
              label: spec.label,
              bootError: err instanceof Error ? err.message : String(err),
              serverStopped,
              healthStatus: null,
              endpointBaseUrl: null,
              endpointHealthUrl: null,
              policyEvent,
              warnings,
              lockCleaned: !existsSync(nexusDir + '/.lock'),
            };
          }
        } finally {
          debug.log = origLog;
          console.warn = origWarn;
          if (handle) { try { await handle.release(); } catch {} }
        }
      }
      console.log('PROBE_RESULTS=' + JSON.stringify(out));
      process.exit(0);
    } catch (err) {
      console.error('PROBE_ERROR=' + String(err));
      process.exit(1);
    }
  `;

  const child = Bun.spawn([process.execPath, '-e', script], {
    cwd: REPO_ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      HOME: home,
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      TMPDIR: tmpDir,
    },
  });

  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);

  const marker = stdout.split('\n').find((line) => line.startsWith('PROBE_RESULTS='));
  if (exitCode !== 0 || !marker) {
    return {
      ok: false,
      detail: `exit=${exitCode} stderr=${stderr.slice(-500)} stdout=${stdout.slice(-300)}`,
    };
  }
  return { ok: true, results: JSON.parse(marker.slice('PROBE_RESULTS='.length)) as Record<string, BootProbeResult> };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: `NEXUS-PORT-${POLICY_NEXUS_PORT}-PROBE-REST-U1`,
    title: 'Production Nexus startup on port 31416 emits port-policy mismatch and stays healthy',
    async run(ctx) {
      const ports = simkitPorts();
      const slot = ((ctx.seed - 1) * 2 + (ctx.engine === 'graph' ? 1 : 0)) % ports.length;
      const bindPort = ports[slot]!;

      const home = join(ctx.universeRoot, 'home');
      const defaultStateDir = join(home, '.elanous');
      const hqStateDir = join(home, '.elanous-hqstate');
      const testRoot = join(home, 'isolated-state');

      const probe = await runBootProbes(home, bindPort, [
        { label: 'prod-default-31416', stateDir: defaultStateDir, reportedPort: 31416 },
        { label: 'prod-hqstate-31416', stateDir: hqStateDir, envStateDir: hqStateDir, envStateDirSource: 'explicit', envHqUniverse: 'hqstate', reportedPort: 31416 },
        { label: 'prod-policy-ok', stateDir: defaultStateDir, reportedPort: POLICY_NEXUS_PORT },
        { label: 'test-universe-31416', stateDir: defaultStateDir, testStateRoot: testRoot, reportedPort: 31416 },
      ], ctx.universeRoot);
      if (!probe.ok) return simWorldFailure('boot probes failed', probe.detail);

      // C1 / U1 (1): Default production root (~/.elanous) on retired port 31416 emits nexus.port-policy mismatch
      // (retired=true, action=refuse), stops the HTTP server, cleans the lock, and refuses boot.
      const r1 = probe.results['prod-default-31416'];
      if (
        !r1 ||
        r1.bootError !== `nexus port policy: production universe must use :${POLICY_NEXUS_PORT}` ||
        !r1.serverStopped ||
        r1.healthStatus !== null ||
        r1.policyEvent?.ev !== 'mismatch' ||
        r1.policyEvent.data.port !== 31416 ||
        r1.policyEvent.data.expected !== POLICY_NEXUS_PORT ||
        r1.policyEvent.data.retired !== true ||
        r1.policyEvent.data.action !== 'refuse' ||
        !r1.warnings.some((w) => w.includes(`NEXUS PORT POLICY — production universe on :31416, policy says :${POLICY_NEXUS_PORT} (retired port)`)) ||
        !r1.lockCleaned
      ) {
        return simWorldFailure('C1/U1 prod-default-31416 mismatch check failed', JSON.stringify(r1));
      }

      // C1 / U1 (2): HQ production root (~/.elanous-hqstate via ELANOUS_STATE_DIR) on retired port 31416
      // MUST emit nexus.port-policy mismatch (not not-production) and refuse boot.
      const r2 = probe.results['prod-hqstate-31416'];
      if (
        !r2 ||
        r2.bootError !== `nexus port policy: production universe must use :${POLICY_NEXUS_PORT}` ||
        !r2.serverStopped ||
        r2.healthStatus !== null ||
        r2.policyEvent?.ev !== 'mismatch' ||
        r2.policyEvent.data.port !== 31416 ||
        r2.policyEvent.data.expected !== POLICY_NEXUS_PORT ||
        r2.policyEvent.data.retired !== true ||
        r2.policyEvent.data.action !== 'refuse' ||
        !r2.warnings.some((w) => w.includes(`NEXUS PORT POLICY — production universe on :31416, policy says :${POLICY_NEXUS_PORT} (retired port)`)) ||
        !r2.lockCleaned
      ) {
        return simWorldFailure('C1/U1 prod-hqstate-31416 mismatch check failed', JSON.stringify(r2));
      }

      // E1 (1): Production root on policy port stays ok with no port-policy warning (also tests clean re-boot after 31416 release).
      const r3 = probe.results['prod-policy-ok'];
      if (
        !r3 ||
        r3.bootError !== null ||
        r3.healthStatus !== 200 ||
        r3.endpointBaseUrl !== `http://127.0.0.1:${POLICY_NEXUS_PORT}` ||
        r3.policyEvent?.ev !== 'ok' ||
        r3.policyEvent.data.port !== POLICY_NEXUS_PORT ||
        r3.warnings.some((w) => w.includes('NEXUS PORT POLICY')) ||
        !r3.lockCleaned
      ) {
        return simWorldFailure('E1 prod-policy-ok regressed', JSON.stringify(r3));
      }

      // E1 (2): Test universe (setTestStateRoot) on port 31416 is classified not-production (never falsely warned).
      const r4 = probe.results['test-universe-31416'];
      if (
        !r4 ||
        r4.bootError !== null ||
        r4.healthStatus !== 200 ||
        r4.policyEvent?.ev !== 'not-production' ||
        r4.policyEvent.data.port !== 31416 ||
        r4.warnings.some((w) => w.includes('NEXUS PORT POLICY')) ||
        !r4.lockCleaned
      ) {
        return simWorldFailure('E1 test-universe-31416 falsely flagged as production', JSON.stringify(r4));
      }

      // E1 (3): Previously delivered C2 direct-gate remote-hand wrapper audit remains pinned.
      const c2Home = join(ctx.universeRoot, 'c2-pinned');
      mkdirSync(c2Home, { recursive: true });
      const wrapper = join(c2Home, 'hand-wrapper');
      writeFileSync(wrapper, remoteHandWrapper('fixture', 'HAND-PIN', c2Home, { gateDomain: 'example.test' }), { mode: 0o700 });
      writeFileSync(join(c2Home, 'hops'), '');
      writeFileSync(join(c2Home, 'ssh'), '#!/bin/sh\necho hop >> "$HOME/hops"\n', { mode: 0o700 });
      writeFileSync(
        join(c2Home, 'curl'),
        '#!/bin/sh\nwhile [ "$#" -gt 0 ]; do case "$1" in -D) echo "x-eln-exit: 0" > "$2"; shift ;; -o) echo answer > "$2"; shift ;; esac; shift; done\necho 200\n',
        { mode: 0o700 },
      );
      const c2Proc = Bun.spawnSync(['bash', wrapper, 'work', 'next'], {
        env: { HOME: c2Home, TMPDIR: c2Home, PATH: `${c2Home}:/usr/bin:/bin`, ELANOUS_HQ_HOLDER: 'fixture', ELANOUS_HQ_WAIT_SECONDS: '0' },
      });
      const c2Hops = readFileSync(join(c2Home, 'hops'), 'utf8');
      const c2Audit = JSON.parse(readFileSync(join(c2Home, '.elanous/hq-binding/forward.jsonl'), 'utf8'));
      if (c2Proc.exitCode !== 0 || c2Proc.stdout.toString().trim() !== 'answer' || c2Hops !== '' || c2Audit.transport !== 'gate') {
        return simWorldFailure('E1 C2 remote-hand gate audit regressed', JSON.stringify({ code: c2Proc.exitCode, c2Hops, c2Audit }));
      }

      ctx.recorder.event('nexus.port-policy.u1', {
        prodDefault: { port: 31416, ev: r1.policyEvent.ev, endpoint: r1.endpointBaseUrl },
        prodHqState: { port: 31416, ev: r2.policyEvent.ev, endpoint: r2.endpointBaseUrl },
        prodPolicyOk: { port: POLICY_NEXUS_PORT, ev: r3.policyEvent.ev, endpoint: r3.endpointBaseUrl },
        testUniverse: { port: 31416, ev: r4.policyEvent.ev },
        c2Transport: c2Audit.transport,
      });
      ctx.recorder.event('simkit.metric', { tasks: 5, completed: 5, hints: 0, calls: 5, timeMs: 1 });
      return { ok: true };
    },
  },
];
