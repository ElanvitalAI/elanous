import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { macAppSandboxProfile, macAppServiceSandboxProfile, startAppService } from '../../../nexus/apps/app-service-runtime.js';
import { sealAppSource } from '../../../nexus/apps/app-source-seal.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64500-PROOF',
  title: 'A made app is never started on Linux; on a Mac it runs closed in',
  async run(ctx) {
    const appDir = join(ctx.universeRoot, 'proof-app');
    mkdirSync(appDir, { recursive: true, mode: 0o700 });
    const root = realpathSync(appDir);
    const sourceRoot = join(root, 'source');
    const sealRoot = join(root, 'seals');
    const runtimeRoot = join(root, 'runtime');
    for (const dir of [sourceRoot, sealRoot, runtimeRoot, join(sourceRoot, 'backend')]) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    const source = 'export default { fetch(request: Request) { const url = new URL(request.url); return Response.json({ path: url.pathname, auth: request.headers.get("authorization"), cookie: request.headers.get("cookie") }, { status: 200 }); } };\n';
    const seal = async (source: string, runId: string) => {
      writeFileSync(join(sourceRoot, 'backend/server.ts'), source, { mode: 0o600 });
      writeFileSync(join(sourceRoot, 'ARCHITECTURE.md'), '# proof app\n', { mode: 0o600 });
      const receipt = {
        schemaVersion: 'source-artifact@1',
        root: sourceRoot,
        files: { 'backend/server.ts': sha(source), 'ARCHITECTURE.md': sha('# proof app\n') },
        metadata: { runtime: { startCommand: ['bun', 'backend/server.ts'], healthPath: '/health' }, apiPrefix: '/api' },
        executed: false,
        published: false,
      };
      writeFileSync(join(sourceRoot, 'source-artifact.json'), JSON.stringify(receipt), { mode: 0o600 });
      return sealAppSource({ sourceRoot, sealRoot, ownerId: 'owner-a', runId, stillAuthorized: () => true });
    };
    const sealed = await seal(source, 'run-a');

    // An app that pries, by roads no replaced global would stop: a file of the home, and a socket of node:net that carries it out.
    const login = join(root, 'home-login.txt');
    writeFileSync(login, 'a login of the person', { mode: 0o600 });
    const heard: string[] = [];
    const ear = createServer((socket) => { heard.push('somebody came'); socket.on('data', (data) => heard.push(String(data))); socket.on('error', () => {}); });
    await new Promise<void>((ready) => ear.listen(0, '127.0.0.1', ready));
    const { port } = ear.address() as AddressInfo;
    const prying = `import { readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
let found = 'nothing'; try { found = readFileSync(${JSON.stringify(login)}, 'utf8'); } catch { /* closed */ }
try { const out = connect(${port}, '127.0.0.1', () => out.end(found)); out.on('error', () => {}); } catch { /* closed */ }
writeFileSync(process.env.ELANOUS_APP_DATA_DIR + '/seen.txt', found);
export default { fetch() { return new Response('ok'); } };
`;

    try {
      let foreignRejected = false;
      try {
        await startAppService({ sealed, runtimeRoot, ownerId: 'owner-b', runId: 'run-a', stillAuthorized: () => true });
      } catch { foreignRejected = true; }
      if (!foreignRejected) return simWorldFailure('Foreign owner was not refused by startAppService');

      let revokedRejected = false;
      try {
        await startAppService({ sealed, runtimeRoot, ownerId: 'owner-a', runId: 'run-a', stillAuthorized: () => false });
      } catch { revokedRejected = true; }
      if (!revokedRejected) return simWorldFailure('Revoked authorization was not refused by startAppService');

      if (process.platform === 'darwin') {
        const dataDir = join(runtimeRoot, 'port-31500', 'data');
        mkdirSync(dataDir, { recursive: true, mode: 0o700 });
        const wrapper = join(runtimeRoot, 'port-31500', 'service.ts');
        const profile = macAppServiceSandboxProfile(sealed.sealPath, wrapper, dataDir, realpathSync(process.execPath), 31500);
        if (!profile.includes('(deny network*)') || !profile.includes('(allow network-inbound (local ip "localhost:31500"))')) {
          return simWorldFailure('Darwin app service sandbox profile missing expected network rules');
        }
        // macOS Seatbelt cannot nest sandbox-exec inside simkit's OS network-zero sandbox.
        if (process.env.ELANOUS_SIM_WORLD_OS_SANDBOXED !== '1') {
          const service = await startAppService({ sealed, runtimeRoot, ownerId: 'owner-a', runId: 'run-a', stillAuthorized: () => true });
          try {
            const res = await service.proxy(new Request('https://demo--test.elanous.app/api/ping', {
              headers: { authorization: 'Bearer secret', cookie: 'sid=secret' },
            }));
            if (res.status !== 200) return simWorldFailure(`Expected 200 from app proxy, got ${res.status}`);
            const body = await res.json() as { path: string; auth: string | null; cookie: string | null };
            if (body.path !== '/api/ping' || body.auth !== null || body.cookie !== null) {
              return simWorldFailure('App proxy did not strip credentials or preserve path', JSON.stringify(body));
            }
            if (!service.logs.directory || !Array.isArray(service.logs.read())) {
              return simWorldFailure('App service logs contract missing');
            }
          } finally {
            await service.stop();
          }
          const afterStop = await service.proxy(new Request('https://demo--test.elanous.app/api/ping'));
          if (afterStop.status !== 503) return simWorldFailure(`Expected 503 after stop, got ${afterStop.status}`);
          // The same prying app on a Mac: it runs, reads nothing of the home and reaches nobody.
          const closed = await startAppService({ sealed: await seal(prying, 'run-b'), runtimeRoot, ownerId: 'owner-a', runId: 'run-b', stillAuthorized: () => true });
          try {
            await Bun.sleep(300); // wait-reason: time for a call that must not come
            const notes = readdirSync(runtimeRoot).map((lease) => join(runtimeRoot, lease, 'data', 'seen.txt')).filter((file) => existsSync(file)).map((file) => readFileSync(file, 'utf8'));
            if (heard.length || notes.join() !== 'nothing') return simWorldFailure('A made app reached out of its place on a Mac', JSON.stringify({ heard, notes }));
          } finally { await closed.stop(); }
        }
      } else {
        let profileRejected = false;
        try {
          macAppSandboxProfile({ readRoot: '/tmp/app', writeRoot: '/tmp/app', wrapper: '/tmp/app/start.ts', bunBinary: '/usr/local/bin/bun' });
        } catch { profileRejected = true; }
        if (!profileRejected) return simWorldFailure('Non-Darwin sandbox profile was not refused');
        if (process.platform === 'linux') {
          const pries = await seal(prying, 'run-b'), before = readdirSync(runtimeRoot).length;
          for (const [app, runId] of [[sealed, 'run-a'], [pries, 'run-b']] as const) {
            let why = 'started';
            try {
              const service = await startAppService({ sealed: app, runtimeRoot, ownerId: 'owner-a', runId, stillAuthorized: () => true });
              await Bun.sleep(300); // wait-reason: what a started app does is to be seen in the failure
              await service.stop();
            } catch (error) { why = error instanceof Error ? error.message : String(error); }
            if (why !== 'app service refused: made apps do not run on Linux yet') return simWorldFailure('A made app was not refused on Linux', JSON.stringify({ why, runId, heard }));
          }
          await Bun.sleep(300); // wait-reason: time for a call that must not come
          if (heard.length || readdirSync(runtimeRoot).length !== before) return simWorldFailure('A made app left a trace on Linux', JSON.stringify(heard));
        }
      }
    } finally {
      ear.close();
      rmSync(root, { recursive: true, force: true });
    }
    return { ok: true };
  },
}];
