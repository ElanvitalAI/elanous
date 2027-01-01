import { deepStrictEqual, strictEqual, ok } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppServiceBinding } from '../../../nexus/apps/app-service-runtime.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-RUN-HOOKS',
  title: 'App service hooks carry values, output and exit safely',
  async run(ctx) {
    const { sealAppSource } = await import('../../../nexus/apps/app-source-seal.js');
    const { startAppService } = await import('../../../nexus/apps/app-service-runtime.js');
    const services: AppServiceBinding[] = [];
    const oldError = console.error;
    const errors: string[] = [];
    try {
      const root = join(ctx.universeRoot, `app-hooks-${ctx.seed}`);
      const sourceRoot = join(root, 'source');
      const sealRoot = join(root, 'seals');
      const runtimeRoot = process.argv[4]!;
      for (const path of [root, sourceRoot, sealRoot, join(sourceRoot, 'backend')]) mkdirSync(path, { mode: 0o700 });
      const source = `export default { fetch(req: Request) { const url = new URL(req.url); if (url.pathname === '/api/exit') { console.log('app-out'); console.error('app-err'); setTimeout(() => process.exit(3), 100); } return Response.json({ value: process.env.APP_COLOR ?? null, path: process.env.PATH, home: process.env.HOME ?? null, options: process.env.NODE_OPTIONS ?? null }); } };\n`;
      const architecture = '# fake app\n';
      const sha = (text: string) => createHash('sha256').update(text).digest('hex');
      writeFileSync(join(sourceRoot, 'backend/server.ts'), source, { mode: 0o600 });
      writeFileSync(join(sourceRoot, 'ARCHITECTURE.md'), architecture, { mode: 0o600 });
      writeFileSync(join(sourceRoot, 'source-artifact.json'), JSON.stringify({ schemaVersion: 'source-artifact@1', root: sourceRoot,
        files: { 'backend/server.ts': sha(source), 'ARCHITECTURE.md': sha(architecture) },
        metadata: { runtime: { startCommand: ['bun', 'backend/server.ts'], healthPath: '/health' }, apiPrefix: '/api' }, executed: false, published: false }), { mode: 0o600 });
      const sealed = await sealAppSource({ sourceRoot, sealRoot, ownerId: 'owner-a', runId: 'run-a', stillAuthorized: () => true });
      const base = { sealed, runtimeRoot, ownerId: 'owner-a', runId: 'run-a', stillAuthorized: () => true };
      const request = (path: string) => new Request(`https://example.invalid${path}`);
      const plain = await startAppService(base);
      services.push(plain);
      deepStrictEqual(await (await plain.proxy(request('/api/env'))).json(), { value: null, path: '/usr/bin:/bin', home: null, options: null }, 'C2 no hooks: expected original environment');
      await plain.proxy(request('/api/exit'));
      const plainLogDeadline = Date.now() + 5000;
      // Output is delivered asynchronously by the child process before it exits.
      while (plain.logs.read().length < 2 && Date.now() < plainLogDeadline) await Bun.sleep(20);
      ok(plain.logs.read().some(record => record.stream === 'stdout' && record.line === 'app-out'), 'main logging records stdout without hooks');
      ok(plain.logs.read().some(record => record.stream === 'stderr' && record.line === 'app-err'), 'main logging records stderr without hooks');
      await plain.stop();
      let envCalls = 0;
      const output: Array<[string, string]> = [];
      const exits: Array<[number | null, string | null]> = [];
      const hookEvents: string[] = [];
      const hooked = await startAppService({ ...base, hooks: {
        env: () => { envCalls++; return { APP_COLOR: 'blue', PATH: 'bad', HOME: 'bad', NODE_OPTIONS: 'bad' }; },
        onOutput: (stream, chunk) => { hookEvents.push('output'); output.push([stream, chunk.toString()]); },
        onExit: (code, signal) => { hookEvents.push('exit'); exits.push([code, signal]); },
      } });
      services.push(hooked);
      deepStrictEqual(await (await hooked.proxy(request('/api/env'))).json(), { value: 'blue', path: '/usr/bin:/bin', home: null, options: null }, 'C1/C2 expected value and unchanged forbidden names');
      strictEqual(envCalls, 1, 'C1 expected env called once');
      await hooked.proxy(request('/api/exit'));
      const deadline = Date.now() + 5000;
      while (exits.length === 0 && Date.now() < deadline) await Bun.sleep(20);
      deepStrictEqual(exits, [[3, null]], 'U1 expected exit code 3');
      const firstExit = hookEvents.indexOf('exit');
      ok(firstExit >= 0 && hookEvents.slice(firstExit + 1).every(event => event !== 'output'), 'U1 output drains before exit hook');
      ok(output.some(([stream, text]) => stream === 'stdout' && text.includes('app-out')), `C1 expected stdout app-out, observed ${JSON.stringify(output)}`);
      ok(output.some(([stream, text]) => stream === 'stderr' && text.includes('app-err')), `C1 expected stderr app-err, observed ${JSON.stringify(output)}`);
      ok(hooked.logs.read().some(record => record.stream === 'stdout' && record.line === 'app-out'), 'main logging records stdout with hooks');
      ok(hooked.logs.read().some(record => record.stream === 'stderr' && record.line === 'app-err'), 'main logging records stderr with hooks');
      console.error = (...args: unknown[]) => { errors.push(args.join(' ')); };
      const throwing = await startAppService({ ...base, hooks: { env: () => { throw new Error('fake'); }, onOutput: () => { throw new Error('fake'); }, onExit: () => { throw new Error('fake'); } } });
      services.push(throwing);
      strictEqual((await throwing.proxy(request('/api/exit'))).status, 200, 'E1 expected app to stay available');
      const failureDeadline = Date.now() + 5000;
      while (errors.length < 3 && Date.now() < failureDeadline) await Bun.sleep(20);
      deepStrictEqual(errors.sort(), ['App service environment hook failed', 'App service exit hook failed', 'App service output hook failed'], 'E1 expected one log per failing hook');
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: `Expected hooked and unhooked sandbox services to meet the contract; observed ${error instanceof Error ? error.message : String(error)}` };
    } finally {
      console.error = oldError;
      for (const service of services.reverse()) await service.stop();
    }
  },
}];

// The simulator replaces only the unavailable OS sandbox device in its own process.
const fs = await import('node:fs');
const cp = await import('node:child_process');
const { mock } = await import('bun:test');
const realExists = fs.existsSync;
const realSpawn = cp.spawn;
mock.module('node:fs', () => ({ ...fs, existsSync: (path: import('node:fs').PathLike) => path === '/usr/bin/sandbox-exec' || realExists(path) }));
mock.module('node:child_process', () => ({ ...cp, spawn: (command: string, args: string[], options: object) => {
  if (command !== '/usr/bin/sandbox-exec' || args[0] !== '-f') throw new Error('unexpected sandbox device invocation');
  return realSpawn(args[2]!, [args[3]!], options);
} }));
Object.defineProperty(process, 'platform', { value: 'darwin' });
const result = await simWorldScenarios[0]!.run({ universeRoot: process.argv[2]!, seed: Number(process.argv[3]) } as never);
console.log(JSON.stringify(result));
