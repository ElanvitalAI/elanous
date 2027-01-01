// Smoke the actual Windows tree after its temporary build/install folder has gone away.
// On non-Windows hosts only, supply the host's sharp native packages so that a
// Windows-only optional dependency does not mask service startup failures.
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** The service was started, and it ended or did not answer. Every other error is one of the trial itself. */
export class ServiceDidNotStart extends Error {}

export async function packedServiceSmoke(archive: string, options: { timeoutMs?: number; hostModules?: string } = {}): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), 'packed-service-smoke-'));
  try {
    const install = join(work, 'elsewhere');
    mkdirSync(install);
    const unpack = spawnSync('tar', ['-xzf', resolve(archive), '-C', install], { encoding: 'utf8' });
    if (unpack.status !== 0) throw new Error(`unpack failed: ${unpack.stderr}`);
    const modules = join(install, 'node_modules'), pkg = join(modules, 'elanous');
    const service = join(pkg, 'service', 'elanous.js');
    if (!existsSync(service)) throw new Error('packed service/elanous.js is missing');
    if (process.platform !== 'win32') {
      const source = options.hostModules ?? join(process.cwd(), 'node_modules');
      const scope = join(source, '@img');
      const { readdirSync } = await import('node:fs');
      if (!existsSync(scope)) throw new Error(`host sharp native packages missing at ${scope}`);
      const names = readdirSync(scope).filter(n => n.includes(`${process.platform === 'darwin' ? 'darwin' : process.platform}-${process.arch}`) && n.startsWith('sharp'));
      if (!names.length) throw new Error(`host sharp native packages missing for ${process.platform}-${process.arch}`);
      mkdirSync(join(modules, '@img'), { recursive: true });
      for (const name of names) cpSync(join(scope, name), join(modules, '@img', name), { recursive: true, dereference: true });
    }
    await installedServiceSmoke(install, work, options);
  } catch (error) {
    if (error instanceof ServiceDidNotStart || error instanceof Error && error.message.startsWith('packed service smoke')) throw error;
    throw new Error(`packed service smoke: ${String(error)}`);
  } finally {
    // A folder that cannot be taken away yet says nothing about the package.
    try { rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); }
    catch (error) { console.error(`packed service smoke: ${work} is left behind (${(error as Error).message})`); }
  }
}

/** Starts the one-file service of an installed folder (`<install>/node_modules/elanous`) and waits for its answer. */
export async function installedServiceSmoke(install: string, work: string, options: { timeoutMs?: number; bun?: string } = {}): Promise<void> {
  const pkg = join(install, 'node_modules', 'elanous'), service = join(pkg, 'service', 'elanous.js'), home = join(work, 'home');
  if (!existsSync(service)) throw new Error('packed service/elanous.js is missing');
  mkdirSync(home);
  let child: ReturnType<typeof spawn> | undefined;
  let output = '', started = false;
  try {
    const port = await new Promise<number>((ok, fail) => {
      const server = createServer(); server.on('error', fail);
      server.listen(0, '127.0.0.1', () => { const address = server.address(); if (!address || typeof address === 'string') return fail(new Error('no port')); const n = address.port; server.close(() => ok(n)); });
    });
    // Enter the one file as runServiceFile does, without a fallback to source.
    const entry = join(work, 'entry.mjs');
    writeFileSync(entry, `globalThis.__elnService = ${JSON.stringify(pkg)};\nprocess.argv = [process.execPath, ${JSON.stringify(join(pkg, 'bin', 'elanous.mjs'))}, 'nexus', 'run', '--port', ${JSON.stringify(String(port))}];\nawait import(${JSON.stringify(service)});\n`);
    // As on a customer's computer: nothing of the release computer's own Elanous, and every folder inside this trial. A service with a
    // state folder of its own does not start without a folder for its tools (12-31: the first real package stopped the release here).
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ELANOUS|ELN)_/i.test(name))) as NodeJS.ProcessEnv;
    const tools = join(home, 'work'); mkdirSync(tools);
    Object.assign(env, { HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), LOCALAPPDATA: join(home, 'AppData', 'Local'),
      ELANOUS_HOME: join(home, 'install'), ELANOUS_STATE_DIR: join(home, 'state'), ELANOUS_TOOL_CWD: tools, ELANOUS_NEXUS_HEADLESS: '1' });
    child = spawn(options.bun ?? process.execPath, [entry], { cwd: install, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const capture = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-16000); };
    child.stdout!.on('data', capture); child.stderr!.on('data', capture);
    let exited = false, exit = '';
    child.on('spawn', () => { started = true; });
    child.on('exit', (code, signal) => { exited = true; exit = `code ${code}, signal ${signal}`; });
    child.on('error', error => { exited = true; exit = error.message; });
    const deadline = Date.now() + (options.timeoutMs ?? 180_000);
    while (Date.now() < deadline) {
      if (exited) throw new Error(`service ended (${exit})`);
      try {
        const response = await fetch(`http://127.0.0.1:${port}/v1/health`, { signal: AbortSignal.timeout(1000) });
        if (response.ok && !exited) return;
      } catch { /* still starting */ }
      // wait-reason: the service needs time to start between two looks at its health.
      await new Promise(r => setTimeout(r, 250));
    }
    throw new Error(`service did not answer before timeout (${exited ? `ended: ${exit}` : 'still running'})`);
  } catch (error) {
    const text = `packed service smoke: ${String(error)}\n--- last service output ---\n${output.slice(-6000)}`;
    throw started ? new ServiceDidNotStart(text) : new Error(text);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const gone = new Promise<void>(r => child!.once('exit', () => r()));
      // wait-reason: the service gets a bounded time to end, first by itself and then after the hard end.
      const within = (ms: number) => Promise.race([gone, new Promise<void>(r => setTimeout(r, ms))]);
      child.kill();
      await within(10_000);
      if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await within(5000); }
    }
  }
}

if (import.meta.main) {
  try { if (!process.argv[2]) throw new Error('usage: packed-service-smoke.ts <elanous-tree.tgz>'); await packedServiceSmoke(process.argv[2]); console.log('packed service smoke: ok'); }
  catch (error) { console.error(error); process.exitCode = 1; }
}
