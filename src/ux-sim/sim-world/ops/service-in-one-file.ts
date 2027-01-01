// Partial SERVICE-IN-ONE-FILE evidence: same-host concurrent source wake requests do not launch twice.
// This does not prove compiled-service delivery, source fallback, or real PC reboot timing.
import { EventEmitter } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createNativeHost, type Spawn } from '../../../../apps/desktop/src/first-run-win-native.js';
import { firstRunPolicy } from '../../../../apps/desktop/src/first-run-setup.js';
import { compiledCli } from '../../../version/directory-lease.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SERVICE-IN-ONE-FILE',
  title: 'Concurrent Windows service wakes share one start (partial)',
  async run(ctx) {
    const version = join(ctx.universeRoot, 'versions', '1.0.0');
    const packageBin = join(version, 'node_modules', 'elanous', 'bin');
    const compiled = join(version, 'compiled', 'bin', 'elanous.mjs');
    mkdirSync(dirname(compiled), { recursive: true });
    writeFileSync(compiled, '');
    writeFileSync(join(version, 'compiled', 'ready.json'), JSON.stringify({ bun: '1.4.2', platform: 'win32-x64', roots: ['nexus run'], bytes: 0 }));
    const selected = compiledCli({ packageBin, argv: ['bun', 'elanous.mjs', 'nexus', 'run'], execArgv: [], env: {}, bun: '1.4.2', platform: 'win32-x64', channel: false });
    ctx.recorder.event('empty-compiled-program', { selected: selected !== null });
    if (selected !== null) return simWorldFailure('empty compiled program selected instead of source', 'empty compiled program selected');
    const local = join(ctx.universeRoot, 'local'), home = join(ctx.universeRoot, 'home');
    const runtime = join(home, '.elanous', 'nexus', 'runtime.json');
    let starts = 0, up = false;
    const host = createNativeHost({
      policy: firstRunPolicy(), localAppData: local, home, env: { NODE_ENV: 'test' },
      isAlive: pid => up && pid === 4242,
      sleep: () => new Promise(resolve => setTimeout(resolve, 0)),
      fetchImpl: (async () => {
        if (!up) throw new Error('offline');
        return new Response(JSON.stringify({ ok: true, nexusVersion: '0.4.28', setupMode: true }));
      }) as unknown as typeof fetch,
      spawnImpl: ((_command: string, args: string[]) => {
        starts++;
        if (args.slice(-2).join(' ') !== 'nexus run') throw new Error('wrong service command');
        const child = new EventEmitter() as EventEmitter & { unref(): void };
        child.unref = () => {};
        setTimeout(() => {
          mkdirSync(dirname(runtime), { recursive: true });
          writeFileSync(runtime, JSON.stringify({ pid: 4242, httpPort: 43100, httpHost: '127.0.0.1' }));
          up = true;
        }, 0);
        return child;
      }) as unknown as Spawn,
    });
    mkdirSync(dirname(host.shimPath), { recursive: true });
    mkdirSync(home, { recursive: true });
    writeFileSync(host.shimPath, '@echo off\r\nrem elanous-wrapper\r\n"C:\\runtime\\bun.exe" "%~dp0..\\current\\node_modules\\elanous\\bin\\elanous.mjs" %*\r\n');
    const failing = createNativeHost({
      policy: firstRunPolicy(), localAppData: join(ctx.universeRoot, 'failed-local'), home: join(ctx.universeRoot, 'failed-home'), env: { NODE_ENV: 'test' },
      spawnImpl: (() => { throw new Error('spawn unavailable'); }) as unknown as Spawn,
    });
    mkdirSync(dirname(failing.shimPath), { recursive: true });
    mkdirSync(join(ctx.universeRoot, 'failed-home'), { recursive: true });
    writeFileSync(failing.shimPath, '@echo off\r\nrem elanous-wrapper\r\n"C:\\runtime\\bun.exe" "%~dp0..\\current\\node_modules\\elanous\\bin\\elanous.mjs" %*\r\n');
    const failed = await failing.wake();
    ctx.recorder.event('source-spawn-failure', { up: failed.up });
    if (failed.up || failed.reason !== 'The Windows service could not be started')
      return simWorldFailure(`expected a start failure; got ${JSON.stringify(failed)}`, 'source spawn failure not reported');
    let waits = 0;
    const asyncFailure = createNativeHost({
      policy: firstRunPolicy(), localAppData: join(ctx.universeRoot, 'async-local'), home: join(ctx.universeRoot, 'async-home'), env: { NODE_ENV: 'test' },
      sleep: () => { waits++; return new Promise(resolve => setTimeout(resolve, 0)); },
      spawnImpl: (() => {
        const child = new EventEmitter() as EventEmitter & { unref(): void };
        child.unref = () => {};
        setTimeout(() => child.emit('error', new Error('spawn unavailable')), 0);
        return child;
      }) as unknown as Spawn,
    });
    mkdirSync(dirname(asyncFailure.shimPath), { recursive: true });
    mkdirSync(join(ctx.universeRoot, 'async-home'), { recursive: true });
    writeFileSync(asyncFailure.shimPath, '@echo off\r\nrem elanous-wrapper\r\n"C:\\runtime\\bun.exe" "%~dp0..\\current\\node_modules\\elanous\\bin\\elanous.mjs" %*\r\n');
    const asyncAnswer = await asyncFailure.wake(10_000);
    ctx.recorder.event('async-source-spawn-failure', { up: asyncAnswer.up, waits });
    if (asyncAnswer.up || asyncAnswer.reason !== 'The Windows service could not be started' || waits !== 1)
      return simWorldFailure(`expected prompt start failure; got ${JSON.stringify(asyncAnswer)} after ${waits} waits`, 'async source spawn failure not reported');
    const answers = await Promise.all([host.wake(), host.wake()]);
    ctx.recorder.event('partial-service-wake', { starts, up: answers.map(a => a.up) });
    if (starts !== 1 || answers.length !== 2 || answers.some(a => !a.up))
      return simWorldFailure(`expected one start and two healthy answers; got ${starts}, ${JSON.stringify(answers)}`, 'concurrent wake started twice or failed');
    return simWorldFailure('partial wake check passed; compiled service fallback and three post-reboot chat timings have not been demonstrated', 'compiled service and reboot evidence missing');
  },
}];
