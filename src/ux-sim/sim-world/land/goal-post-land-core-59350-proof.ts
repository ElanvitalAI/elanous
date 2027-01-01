// POST-LAND-CORE-59350 — Existing installations retain LAN binding while new installations default to loopback on pwa start
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { utimesSync } from 'node:fs';
import { runPwaStart } from '../../../cli/pwa-start.js';


import { simCli } from '../../in-process-cli.js';
import { simkitPorts } from '../../simkit/isolation.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const mainScenario: SimWorldScenario = {
  id: 'GOAL-POST-LAND-CORE-59350-MAIN-PROOF',
  title: 'Existing PWA installations retain LAN access',
  async run(ctx) {
    const previous = process.env.ELANOUS_STATE_DIR;
    const previousSource = process.env.ELANOUS_STATE_DIR_SOURCE;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    const previousHost = process.env.ELANOUS_NEXUS_HTTP_HOST;
    const existing = join(ctx.universeRoot, 'existing');
    const fresh = join(ctx.universeRoot, 'fresh');
    const recent = join(ctx.universeRoot, 'recent');
    mkdirSync(existing, { recursive: true });
    mkdirSync(fresh, { recursive: true });
    mkdirSync(recent, { recursive: true });
    writeFileSync(join(recent, 'pwa-registry.json'), '{"version":1,"instances":[]}');
    utimesSync(join(recent, 'pwa-registry.json'), new Date('2027-01-01T00:00:00Z'), new Date('2027-01-01T00:00:00Z'));
    writeFileSync(join(existing, 'pwa-registry.json'), '{"version":1,"instances":[]}');
    utimesSync(join(existing, 'pwa-registry.json'), new Date('2026-12-01T00:00:00Z'), new Date('2026-12-01T00:00:00Z'));
    delete process.env.ELANOUS_NEXUS_HTTP_HOST;
    const start = async (root: string, httpHost?: string) => {
      process.env.ELANOUS_STATE_DIR = root;
      let host = '';
      const result = await runPwaStart({
        httpPort: 43123, ...(httpHost ? { httpHost } : {}),
        out: { log() {}, error() {} },
        readShareSwitchFn: () => 'disabled',
        bgLaunchFn: async ({ forwardArgs }) => {
          host = forwardArgs?.[(forwardArgs?.indexOf('--http-host') ?? -1) + 1] ?? '';
          return { exitCode: 0 };
        },
      });
      if (result.exitCode !== 0) throw new Error(`PWA start exited ${result.exitCode}`);
      return host;
    };
    try {
      const oldHost = await start(existing);
      const oldRestart = await start(existing);
      const newHost = await start(fresh);
      const recentHost = await start(recent);
      writeFileSync(join(fresh, 'pwa-registry.json'), '{"version":1,"instances":[]}');
      const newRestart = await start(fresh);
      process.env.ELANOUS_NEXUS_HTTP_HOST = '10.0.0.7';
      const envHost = await start(existing);
      const explicitHost = await start(existing, '127.0.0.2');
      ctx.recorder.event('pwa.hosts', { oldHost, oldRestart, newHost, newRestart, envHost, explicitHost });
      if (oldHost !== '0.0.0.0') return { ok: false, reason: 'synthetic pre-upgrade installation loses LAN access', diff: `existing=${oldHost}` };
      if (oldRestart !== '0.0.0.0') return { ok: false, reason: 'existing installation must retain LAN access after restart', diff: `restart=${oldRestart}` };
      if (newHost !== '127.0.0.1' || newRestart !== '127.0.0.1' || recentHost !== '127.0.0.1') return { ok: false, reason: 'new installation remains local after restart', diff: `fresh=${newHost} restart=${newRestart} recent=${recentHost}` };
      if (envHost !== '10.0.0.7' || explicitHost !== '127.0.0.2') return { ok: false, reason: 'explicit hosts retain precedence', diff: `env=${envHost} explicit=${explicitHost}` };
      writeFileSync(join(fresh, 'pwa-default-host-v1'), 'unknown');
      process.env.ELANOUS_STATE_DIR = fresh;
      let launched = false;
      const invalid = await runPwaStart({ out: { log() {}, error() {} }, bgLaunchFn: async () => { launched = true; return { exitCode: 0 }; } });
      if (invalid.exitCode !== 1 || launched) return { ok: false, reason: 'invalid marker must refuse startup', diff: `exit=${invalid.exitCode} launched=${launched}` };
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous;
      if (previousSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = previousSource;
      if (previousHost === undefined) delete process.env.ELANOUS_NEXUS_HTTP_HOST; else process.env.ELANOUS_NEXUS_HTTP_HOST = previousHost;
    }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  mainScenario,
  {
    id: 'GOAL-POST-LAND-CORE-59350-PROOF',
    title: 'Existing installations retain LAN binding while new installations default to loopback on pwa start',
    async run(ctx) {
      const root = ctx.universeRoot;
      const staticDir = join(root, 'pwa');
      const existingRoot = join(root, 'existing');
      const freshRoot = join(root, 'fresh');
      const wrapper = join(root, 'terminal.mjs');
      const [existingPort, freshPort] = simkitPorts();
      if (!existingPort || !freshPort) {
        return simWorldFailure('missing isolated ports', 'simkitPorts() returned fewer than 2 ports');
      }

      mkdirSync(staticDir, { recursive: true });
      mkdirSync(existingRoot, { recursive: true });
      mkdirSync(freshRoot, { recursive: true });
      writeFileSync(
        join(existingRoot, 'config.json'),
        JSON.stringify({
          version: 1,
          global: { nexus: { pwa: { shareTailnet: 'disabled' } } },
          tabs: {},
        }, null, 2),
      );
      writeFileSync(
        wrapper,
        `Object.defineProperty(process.stdin, 'isTTY', { value: true }); await import(${JSON.stringify(pathToFileURL(resolve(import.meta.dir, '../../../../bin/elanous.mjs')).href)});`,
      );

      const runtimePathFor = (stateDir: string) => join(stateDir, 'nexus', 'runtime.json');
      const readRuntime = (stateDir: string): { pid?: number; httpHost?: string } | null => {
        try {
          return JSON.parse(readFileSync(runtimePathFor(stateDir), 'utf8')) as { pid?: number; httpHost?: string };
        } catch {
          return null;
        }
      };

      async function health(port: number): Promise<number | null> {
        return await new Promise((resolveResult, reject) => {
          const req = get({ host: '127.0.0.1', port, path: '/v1/health', timeout: 1000 }, (res) => {
            res.resume();
            if (res.statusCode === undefined) reject(new Error('health response missing status'));
            else resolveResult(res.statusCode);
          });
          req.on('timeout', () => req.destroy(new Error('health request timed out')));
          req.on('error', (error) => {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === 'ECONNREFUSED' || code === 'ECONNRESET') resolveResult(null);
            else reject(error);
          });
        });
      }

      async function stopDaemon(stateDir: string, port: number) {
        const rt = readRuntime(stateDir);
        const pid = rt?.pid;
        if (typeof pid === 'number' && Number.isInteger(pid) && pid > 1) {
          try { process.kill(pid, 'SIGINT'); } catch { /* already exited */ }
          for (let i = 0; i < 100; i++) {
            try {
              if (await health(port) === null) return;
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') throw error;
            }
            await Bun.sleep(100);
          }
          throw new Error(`daemon failed to stop for ${stateDir}`);
        }
      }

      async function startPwa(
        stateDir: string,
        port: number,
        extra: string[],
        hostEnv?: string,
      ): Promise<{ httpHost: string | undefined }> {
        const cli = await simCli(
          [
            'nexus', 'pwa', 'start',
            '--http-port', String(port),
            '--tool-cwd', root,
            ...extra,
          ],
          {
            mode: 'spawn',
            entrypoint: wrapper,
            injectTestFlag: false,
            stateRoot: stateDir,
            configRoot: stateDir,
            cwd: root,
            allowPaths: [['nexus', 'pwa', 'start']],
            env: {
              HOME: stateDir,
              ELANOUS_CONFIG_DIR: stateDir,
              ELANOUS_STATE_DIR: stateDir,
              ELANOUS_STATE_DIR_SOURCE: 'explicit',
              ELANOUS_NEXUS_DIR: join(stateDir, 'nexus'),
              ELANOUS_PWA_STATIC_DIR: staticDir,
              ELANOUS_NEXUS_HTTP_HOST: hostEnv,
              ELANOUS_SIM_WORLD_ISOLATION: process.env.ELANOUS_SIM_WORLD_ISOLATION,
            },
            timeoutMs: 45_000,
          },
        );
        if (cli.exitCode !== 0) {
          throw new Error(`pwa start failed (${cli.exitCode}): ${cli.stdout.slice(-800)} ${cli.stderr.slice(-800)}`);
        }
        for (let i = 0; i < 150; i++) {
          const rt = readRuntime(stateDir);
          if (await health(port) === 200 && rt?.httpHost) {
            return { httpHost: rt.httpHost };
          }
          await Bun.sleep(100);
        }
        throw new Error(`daemon did not become healthy on :${port}`);
      }

      try {
        // 1. Existing installation restarted via `pwa start` without host flags/env preserves 0.0.0.0.
        const existingFirst = await startPwa(existingRoot, existingPort, []);
        if (existingFirst.httpHost !== '0.0.0.0') {
          return simWorldFailure(
            `existing installation lost LAN binding: expected 0.0.0.0, got ${existingFirst.httpHost ?? 'missing'}`,
            'existing installation must preserve 0.0.0.0 on pwa start',
          );
        }
        await stopDaemon(existingRoot, existingPort);

        const existingRestart = await startPwa(existingRoot, existingPort, []);
        if (existingRestart.httpHost !== '0.0.0.0') {
          return simWorldFailure(
            `existing installation changed on second restart: expected 0.0.0.0, got ${existingRestart.httpHost ?? 'missing'}`,
            'existing installation must keep 0.0.0.0 across restarts',
          );
        }
        await stopDaemon(existingRoot, existingPort);

        // 2. New installation defaults to 127.0.0.1 on first start and on restart.
        const freshFirst = await startPwa(freshRoot, freshPort, []);
        if (freshFirst.httpHost !== '127.0.0.1') {
          return simWorldFailure(
            `new installation did not default to loopback: expected 127.0.0.1, got ${freshFirst.httpHost ?? 'missing'}`,
            'new installation must default to 127.0.0.1',
          );
        }
        await stopDaemon(freshRoot, freshPort);

        const freshRestart = await startPwa(freshRoot, freshPort, []);
        if (freshRestart.httpHost !== '127.0.0.1') {
          return simWorldFailure(
            `new installation flipped on restart: expected 127.0.0.1, got ${freshRestart.httpHost ?? 'missing'}`,
            'new installation must remain 127.0.0.1 on restart',
          );
        }
        await stopDaemon(freshRoot, freshPort);

        // 3. Explicit host flags and environment overrides are respected on both.
        const explicitWide = await startPwa(freshRoot, freshPort, ['--http-host', '0.0.0.0']);
        if (explicitWide.httpHost !== '0.0.0.0') {
          return simWorldFailure(
            `explicit --http-host 0.0.0.0 ignored: got ${explicitWide.httpHost ?? 'missing'}`,
            'explicit --http-host must be respected',
          );
        }
        await stopDaemon(freshRoot, freshPort);

        const explicitLoopback = await startPwa(existingRoot, existingPort, ['--http-host', '127.0.0.1']);
        if (explicitLoopback.httpHost !== '127.0.0.1') {
          return simWorldFailure(
            `explicit --http-host 127.0.0.1 ignored: got ${explicitLoopback.httpHost ?? 'missing'}`,
            'explicit --http-host must override preserved binding',
          );
        }
        await stopDaemon(existingRoot, existingPort);

        const envWide = await startPwa(freshRoot, freshPort, [], '0.0.0.0');
        if (envWide.httpHost !== '0.0.0.0') {
          return simWorldFailure(
            `ELANOUS_NEXUS_HTTP_HOST=0.0.0.0 ignored: got ${envWide.httpHost ?? 'missing'}`,
            'environment host override must be respected',
          );
        }
        await stopDaemon(freshRoot, freshPort);

        const existingCfg = JSON.parse(readFileSync(join(existingRoot, 'config.json'), 'utf8')) as {
          global?: { nexus?: { pwa?: { httpHost?: string } } };
        };
        if (existingCfg.global?.nexus?.pwa?.httpHost !== '0.0.0.0') {
          return simWorldFailure(
            `existing config did not preserve httpHost: got ${existingCfg.global?.nexus?.pwa?.httpHost ?? 'missing'}`,
            'existing installation config must preserve 0.0.0.0',
          );
        }

        ctx.recorder.event('pwa-start-host-preservation', {
          existingFirst: existingFirst.httpHost,
          existingRestart: existingRestart.httpHost,
          freshFirst: freshFirst.httpHost,
          freshRestart: freshRestart.httpHost,
          explicitWide: explicitWide.httpHost,
          explicitLoopback: explicitLoopback.httpHost,
          envWide: envWide.httpHost,
          configExists: existsSync(join(freshRoot, 'config.json')),
        });
        return { ok: true };
      } finally {
        await stopDaemon(existingRoot, existingPort);
        await stopDaemon(freshRoot, freshPort);
      }
    },
  },
];
