import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { networkInterfaces } from 'node:os';
import { pathToFileURL } from 'node:url';
import { get } from 'node:http';
import { simCli } from '../../in-process-cli.js';
import { simkitPorts } from '../../simkit/isolation.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SERVICE-LISTENS-INSIDE-FIRST',
  title: 'Terminal service binds locally unless a host was chosen',
  async run(ctx) {
    const root = ctx.universeRoot;
    const state = join(root, 'state');
    const staticDir = join(root, 'pwa');
    const wrapper = join(root, 'terminal.mjs');
    const port = simkitPorts()[0]!;
    // A sandbox has its own network namespace. Add a synthetic non-loopback
    // address there, never to the host; fail closed if the device is unavailable.
    let outside = Object.values(networkInterfaces()).flat().find(i => i && i.family === 'IPv4' && !i.internal)?.address;
    if (!outside && process.platform === 'linux' && process.env.ELANOUS_SIM_WORLD_ISOLATION !== 'in-process') {
      const ip = Bun.spawnSync(['ip', 'addr', 'add', '192.0.2.2/32', 'dev', 'lo'], { stdout: 'ignore', stderr: 'ignore' });
      if (ip.exitCode === 0 || Object.values(networkInterfaces()).flat().some(i => i?.address === '192.0.2.2')) outside = '192.0.2.2';
    }
    if (!outside) return simWorldFailure('no non-loopback interface available', 'Cannot measure outside connectivity');
    const outsideAddress = outside;
    mkdirSync(state, { recursive: true });
    mkdirSync(staticDir, { recursive: true });
    // A terminal device supplies isTTY; all command parsing, launch and daemon work is production code.
    writeFileSync(wrapper, `Object.defineProperty(process.stdin, 'isTTY', { value: true }); await import(${JSON.stringify(pathToFileURL(resolve(import.meta.dir, '../../../../bin/elanous.mjs')).href)});`);
    const env = { HOME: root, ELANOUS_PWA_STATIC_DIR: staticDir, ELANOUS_NEXUS_HTTP_HOST: undefined,
      ELANOUS_SIM_WORLD_ISOLATION: process.env.ELANOUS_SIM_WORLD_ISOLATION };
    const runtimePath = join(state, 'nexus', 'runtime.json');
    const readPid = (): number | undefined => {
      try {
        const pid: unknown = JSON.parse(readFileSync(runtimePath, 'utf8')).pid;
        return typeof pid === 'number' && Number.isInteger(pid) && pid > 1 ? pid : undefined;
      } catch { return undefined; }
    };
    async function health(host: string): Promise<number | null> {
      return await new Promise((resolveResult, reject) => {
        const req = get({ host, port, path: '/v1/health', timeout: 1000 }, res => {
          res.resume();
          if (res.statusCode === undefined) reject(new Error('health response missing status'));
          else resolveResult(res.statusCode);
        });
        req.on('timeout', () => req.destroy(new Error('health request timed out')));
        req.on('error', error => {
          if ((error as NodeJS.ErrnoException).code === 'ECONNREFUSED') resolveResult(null);
          else reject(error);
        });
      });
    }
    async function stop() {
      if (!existsSync(runtimePath)) return;
      const pid = readPid();
      if (pid === undefined) throw new Error('missing daemon pid');
      try { process.kill(pid, 'SIGINT'); } catch { /* already exited */ }
      for (let i = 0; i < 100; i++) {
        try { if (await health('127.0.0.1') === null) return; }
        catch (error) {
          // An in-flight request may be reset while the daemon closes.
          if ((error as NodeJS.ErrnoException).code !== 'ECONNRESET') throw error;
        }
        await Bun.sleep(100);
      }
      throw new Error('daemon failed to stop');
    }
    async function start(extra: string[], hostEnv?: string) {
      const cli = await simCli(['nexus', 'run', '--port', String(port), '--tool-cwd', root, '--no-auto-build', '--no-auto-install', '--no-auto-restart', '--no-watch', '--no-mcp', '--no-auth', ...extra], {
        mode: 'spawn', entrypoint: wrapper, stateRoot: state, configRoot: state, cwd: root,
        allowPaths: [['nexus', 'run']], env: { ...env, ELANOUS_NEXUS_HTTP_HOST: hostEnv }, timeoutMs: 45000,
      });
      if (cli.exitCode !== 0) throw new Error(`launcher failed: ${cli.stdout.slice(-1000)} ${cli.stderr.slice(-1000)}`);
      for (let i = 0; i < 150; i++) {
        if (await health('127.0.0.1') === 200 && readPid() !== undefined) return;
        await Bun.sleep(100);
      }
      throw new Error('daemon did not become healthy');
    }
    try {
      await start([]);
      if (await health('127.0.0.1') !== 200 || await health(outsideAddress) !== null)
        return simWorldFailure('fresh listener was not inside only', 'loopback must answer and outside must refuse');
      await stop();
      await start([], '0.0.0.0');
      if (await health(outsideAddress) !== 200) return simWorldFailure('environment host ignored', 'wide host must answer outside');
      await stop();
      await start(['--http-host', '127.0.0.1'], '0.0.0.0');
      if (await health('127.0.0.1') !== 200 || await health(outsideAddress) !== null)
        return simWorldFailure('command host did not win', 'explicit loopback must override environment');
      await stop();
      await start(['--http-host', '0.0.0.0']);
      if (await health(outsideAddress) !== 200) return simWorldFailure('explicit wide host ignored', 'wide host must answer outside');
      await stop();
      // Restart the same installed service definition, including its explicit host.
      await start(['--http-host', '0.0.0.0']);
      if (await health(outsideAddress) !== 200) return simWorldFailure('explicit wide installation was narrowed', 'restart must preserve its configured host');
      ctx.recorder.event('live-listeners', { checked: ['fresh', 'environment', 'precedence', 'wide', 'restart'] });
      return { ok: true };
    } finally { await stop(); }
  },
}];
