// Test universe ports are excluded from the Nexus port-policy probe.
// Drives the real `runNexus` boot path + real `startNexusHttpServer` + real `resolveDaemonEndpoint`
// against synthetic test-universe and production-universe HOMEs under `ctx.universeRoot`,
// plus the pinned C2 remote-hand gate audit.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../../nexus/default-port.js';
import { checkNexusPort, loadNexusPortPolicy } from '../../../nexus/universe-ports.js';
import { simkitPorts } from '../../simkit/isolation.js';

const bootModule = './nexus-port-' + String(DEFAULT_NEXUS_HTTP_PORT) + '-probe-rest-u1.js';
const { simWorldScenarios: bootScenarios } = await import(bootModule);
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const modUrl = (rel: string): string => pathToFileURL(join(REPO_ROOT, rel)).href;

interface BootProbeSpec {
  readonly label: string;
  readonly stateDir: string;
  readonly envStateDir?: string;
  readonly envStateDirSource?: string;
  readonly testStateRoot?: string;
  readonly globalTestFlagRoot?: string;
  readonly reportedPort: number;
}

interface BootProbeResult {
  readonly label: string;
  readonly bootError: string | null;
  readonly serverStopped: boolean;
  readonly healthStatus: number | null;
  readonly endpointBaseUrl: string | null;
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
    mkdirSync(join(spec.testStateRoot ?? spec.globalTestFlagRoot ?? spec.stateDir, 'nexus'), { recursive: true });
  }

  const script = `
    import { existsSync } from 'node:fs';
    import { applyTestFlagFromArgv } from ${JSON.stringify(modUrl('src/cli/test-flag.ts'))};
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
    const origArgv = [...process.argv];
    const out = {};

    try {
      for (const spec of specs) {
        process.argv = [...origArgv];
        applyTestFlagFromArgv({ apply: () => {} });
        resetEffectiveInstanceRoot();
        resetElanousConfigDir();
        setTestStateRoot(null);
        resetUserConfig();
        if (spec.envStateDir) process.env.ELANOUS_STATE_DIR = spec.envStateDir;
        else delete process.env.ELANOUS_STATE_DIR;
        if (spec.envStateDirSource) process.env.ELANOUS_STATE_DIR_SOURCE = spec.envStateDirSource;
        else delete process.env.ELANOUS_STATE_DIR_SOURCE;
        if (spec.testStateRoot) setTestStateRoot(spec.testStateRoot);
        if (spec.globalTestFlagRoot) {
          process.argv = [origArgv[0] ?? 'bun', origArgv[1] ?? 'eln', '--test=' + spec.globalTestFlagRoot];
          applyTestFlagFromArgv({ cwd: spec.globalTestFlagRoot, apply: () => {} });
        }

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
    id: `NEXUS-PORT-${DEFAULT_NEXUS_HTTP_PORT}-PROBE-REST-E1`,
    title: 'Test universe ports are excluded from Nexus port-policy probe',
    async run(ctx) {
      const ports = simkitPorts();
      const slot = ((ctx.seed - 1) * 2 + (ctx.engine === 'graph' ? 1 : 0)) % ports.length;
      const bindPort = ports[slot]!;

      const home = join(ctx.universeRoot, 'home');
      const verdict = checkNexusPort({ stateDir: join(home, '.elanous'), port: 31416, isTest: true }, loadNexusPortPolicy(), home);
      if (verdict.kind !== 'not-production') return simWorldFailure('test universe judged as production', JSON.stringify(verdict));
      const boot = bootScenarios[0];
      if (!boot) return simWorldFailure('boot scenario missing', 'Cannot verify the Nexus boot path');
      const legacyBoot = await boot.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'legacy-main'), recorder: { event() {} } });
      if (!legacyBoot.ok) return legacyBoot;

      const prodStateDir = join(home, '.elanous');
      const testRoot = join(home, 'isolated-state');
      const testDotDir = join(home, '.elanous-test');
      const testFlagRoot = join(home, 'flag-test-root');

      const probe = await runBootProbes(home, bindPort, [
        { label: 'test-set-root-31416', stateDir: prodStateDir, testStateRoot: testRoot, reportedPort: 31416 },
        { label: 'test-env-source-31420', stateDir: prodStateDir, envStateDirSource: 'test', reportedPort: 31420 },
        { label: 'test-dot-dir-31455', stateDir: testDotDir, envStateDir: testDotDir, reportedPort: 31455 },
        { label: 'test-global-flag-31416', stateDir: prodStateDir, globalTestFlagRoot: testFlagRoot, reportedPort: 31416 },
        { label: 'prod-retired-31416', stateDir: prodStateDir, reportedPort: 31416 },
        { label: `prod-ok-${DEFAULT_NEXUS_HTTP_PORT}`, stateDir: prodStateDir, reportedPort: DEFAULT_NEXUS_HTTP_PORT },
      ], ctx.universeRoot);
      if (!probe.ok) return simWorldFailure('boot probes failed', probe.detail);

      // C1 / U1: Test universe ports (via setTestStateRoot, ELANOUS_STATE_DIR_SOURCE=test, .elanous-test, or --test)
      // are excluded from the production port-policy probe (classified not-production, never warned).
      for (const [label, port] of [
        ['test-set-root-31416', 31416],
        ['test-env-source-31420', 31420],
        ['test-dot-dir-31455', 31455],
        ['test-global-flag-31416', 31416],
      ] as const) {
        const r = probe.results[label];
        if (
          !r ||
          r.bootError !== null ||
          r.healthStatus !== 200 ||
          r.policyEvent?.ev !== 'not-production' ||
          r.policyEvent.data.port !== port ||
          r.warnings.some((w) => w.includes('NEXUS PORT POLICY')) ||
          !r.lockCleaned
        ) {
          return simWorldFailure(`C1/U1 ${label} was not excluded from port-policy probe`, JSON.stringify(r));
        }
      }

      // E1 (1): Production root on retired port 31416 emits mismatch warning and refuses boot (on_mismatch: refuse).
      const rProdMismatch = probe.results['prod-retired-31416'];
      if (
        !rProdMismatch ||
        rProdMismatch.bootError !== `nexus port policy: production universe must use :${DEFAULT_NEXUS_HTTP_PORT}` ||
        !rProdMismatch.serverStopped ||
        rProdMismatch.healthStatus !== null ||
        rProdMismatch.policyEvent?.ev !== 'mismatch' ||
        rProdMismatch.policyEvent.data.port !== 31416 ||
        rProdMismatch.policyEvent.data.expected !== DEFAULT_NEXUS_HTTP_PORT ||
        rProdMismatch.policyEvent.data.retired !== true ||
        rProdMismatch.policyEvent.data.action !== 'refuse' ||
        !rProdMismatch.warnings.some((w) => w.includes(`NEXUS PORT POLICY — production universe on :31416, policy says :${DEFAULT_NEXUS_HTTP_PORT} (retired port)`)) ||
        !rProdMismatch.lockCleaned
      ) {
        return simWorldFailure('E1 prod-retired-31416 regressed', JSON.stringify(rProdMismatch));
      }

      // E1 (2): Production root on default port stays ok with no port-policy warning.
      const rProdOk = probe.results[`prod-ok-${DEFAULT_NEXUS_HTTP_PORT}`];
      if (
        !rProdOk ||
        rProdOk.bootError !== null ||
        rProdOk.healthStatus !== 200 ||
        rProdOk.endpointBaseUrl !== `http://127.0.0.1:${DEFAULT_NEXUS_HTTP_PORT}` ||
        rProdOk.policyEvent?.ev !== 'ok' ||
        rProdOk.policyEvent.data.port !== DEFAULT_NEXUS_HTTP_PORT ||
        rProdOk.warnings.some((w) => w.includes('NEXUS PORT POLICY')) ||
        !rProdOk.lockCleaned
      ) {
        return simWorldFailure(`E1 prod-ok-${DEFAULT_NEXUS_HTTP_PORT} regressed`, JSON.stringify(rProdOk));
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

      ctx.recorder.event('nexus.port-policy.e1', {
        testSetRoot: probe.results['test-set-root-31416']?.policyEvent?.ev,
        testEnvSource: probe.results['test-env-source-31420']?.policyEvent?.ev,
        testDotDir: probe.results['test-dot-dir-31455']?.policyEvent?.ev,
        testGlobalFlag: probe.results['test-global-flag-31416']?.policyEvent?.ev,
        prodMismatch: rProdMismatch.policyEvent.ev,
        prodOk: rProdOk.policyEvent.ev,
        c2Transport: c2Audit.transport,
      });
      ctx.recorder.event('simkit.metric', { tasks: 7, completed: 7, hints: 0, calls: 7, timeMs: 1 });
      return { ok: true };
    },
  },
];
