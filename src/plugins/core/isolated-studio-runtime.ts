import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';
import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import type { ElanousPlugin, PluginContext } from './types.js';
import type { PluginManifest } from './manifest.js';

/** The installed-studio boundary is deliberately a process boundary, not a
 *  promise that a plugin will remember not to inspect the host. */
const CHILD_SOURCE = String.raw`
  const { createInterface } = await import('node:readline');
  const modulePath = process.argv[1];
  const send = (value) => process.stdout.write(JSON.stringify(value) + '\n');
  send({ event: 'boundary-ready' });
  const loaded = await import(modulePath);
  const plugin = loaded.default ?? loaded.plugin;
  // Plugin diagnostics must not corrupt the tiny RPC stream.
  console.log = (...args) => process.stderr.write(args.map(String).join(' ') + '\n');
  console.info = console.log;
  let stopped = false;
  const context = (state) => ({
    pluginName: plugin.name,
    state,
    setState() {},
    log() {},
    hudSet() {},
    requestRender() {},
    focusPane() {},
    runSlash() {},
    submitText() {},
  });
  send({ event: 'ready', pid: process.pid, name: plugin.name });
  for await (const line of createInterface({ input: process.stdin })) {
    if (stopped) break;
    let request;
    try { request = JSON.parse(line); } catch { send({ event: 'protocol-error', error: 'invalid request' }); continue; }
    try {
      if (request.command === 'activate') {
        const result = await plugin.onActivate?.(context(request.state));
        send({ event: 'result', id: request.id, result });
      } else if (request.command === 'deactivate') {
        await plugin.onDeactivate?.(context(request.state));
        send({ event: 'result', id: request.id, result: null });
        stopped = true;
      } else {
        send({ event: 'error', id: request.id, error: 'unknown command' });
      }
    } catch (error) {
      send({ event: 'error', id: request.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
`;

type ChildMessage = { event: string; id?: string; pid?: number; name?: string; result?: unknown; error?: string };

type SandboxLaunch = { command: string; args: string[]; modulePath: string };

export class StudioBoundaryUnavailable extends Error {}

function sandboxLaunch(pluginDir: string, entry: string): SandboxLaunch {
  const directory = realpathSync(pluginDir);
  const module = relative(directory, realpathSync(entry));
  if (!module || module === '..' || module.startsWith(`..${sep}`) || isAbsolute(module)) {
    throw new Error('studio entry is outside its directory');
  }
  const modulePath = `/studio/${module.split('\\').join('/')}`;
  const bun = realpathSync(process.execPath);
  if (process.platform === 'linux') {
    const bwrap = ['/usr/bin/bwrap', '/bin/bwrap'].find(path => existsSync(path));
    const arch = process.arch === 'x64' ? 'x86_64-linux-gnu' : process.arch === 'arm64' ? 'aarch64-linux-gnu' : null;
    const loader = process.arch === 'x64' ? '/lib64/ld-linux-x86-64.so.2' : '/lib/ld-linux-aarch64.so.1';
    if (!bwrap || !arch) throw new StudioBoundaryUnavailable('restricted studio boundary is unavailable');
    const libraries = [loader, ...['libc.so.6', 'libm.so.6', 'libdl.so.2', 'libpthread.so.0'].map(name => `/lib/${arch}/${name}`)];
    if (libraries.some(path => !existsSync(path))) throw new StudioBoundaryUnavailable('restricted studio runtime libraries are unavailable');
    return {
      command: bwrap,
      modulePath,
      args: [
        '--unshare-all', '--die-with-parent', '--new-session', '--tmpfs', '/',
        ...libraries.flatMap(path => ['--ro-bind', path, path]),
        '--ro-bind', bun, '/runtime/bun',
        '--ro-bind', directory, '/studio',
        '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
        '--chdir', '/studio', '--clearenv',
        '/runtime/bun', '-e', CHILD_SOURCE, modulePath,
      ],
    };
  }
  throw new StudioBoundaryUnavailable(`restricted studio boundary is unavailable on ${process.platform}`);
}

class IsolatedStudioRuntime {
  private child: ChildProcessWithoutNullStreams | null = null;
  private lines: Interface | null = null;
  private nextId = 0;
  private readonly pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void }>();
  private readyResolve: ((value: ChildMessage) => void) | null = null;
  private readyReject: ((error: Error) => void) | null = null;
  private started = false;
  private boundaryReady = false;
  pid: number | null = null;

  constructor(private readonly pluginDir: string, private readonly entry: string) {}

  async start(): Promise<void> {
    if (this.started) return;
    const launch = sandboxLaunch(this.pluginDir, this.entry);
    const child = spawn(launch.command, launch.args, { env: {}, stdio: ['pipe', 'pipe', 'pipe'] } as any) as ChildProcessWithoutNullStreams;
    this.child = child;
    child.on('error', error => { if (this.child === child) this.fail(new StudioBoundaryUnavailable(`restricted studio boundary failed: ${error.message}`)); });
    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      const message = `studio process exited (${code ?? signal ?? 'unknown'})`;
      this.fail(!this.boundaryReady ? new StudioBoundaryUnavailable(`restricted studio boundary is unavailable: ${message}`) : new Error(message));
    });
    child.stderr.on('data', () => {});
    this.lines = createInterface({ input: child.stdout });
    this.lines.on('line', line => this.receive(line));
    const ready = new Promise<ChildMessage>((resolveReady, rejectReady) => {
      this.readyResolve = resolveReady;
      this.readyReject = rejectReady;
    });
    const message = await ready;
    this.pid = message.pid ?? null;
    this.started = true;
  }

  async activate(state: unknown): Promise<unknown> {
    try {
      await this.start();
      return await this.request('activate', state);
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.child = null;
    this.started = false;
    this.boundaryReady = false;
    this.pid = null;
    this.lines?.close();
    this.lines = null;
    try { child.kill(); } catch { /* already gone */ }
    this.fail(new Error('studio process stopped'));
  }

  private request(command: string, state: unknown): Promise<unknown> {
    const child = this.child;
    if (!child || !child.stdin.writable) return Promise.reject(new Error('studio process is not running'));
    const id = `request-${this.nextId++}`;
    return new Promise((resolveRequest, rejectRequest) => {
      this.pending.set(id, { resolve: resolveRequest, reject: rejectRequest });
      child.stdin.write(JSON.stringify({ command, id, state }) + '\n');
    });
  }

  private receive(line: string): void {
    let message: ChildMessage;
    try { message = JSON.parse(line) as ChildMessage; } catch { return; }
    if (message.event === 'boundary-ready') { this.boundaryReady = true; return; }
    if (message.event === 'ready') { this.readyResolve?.(message); this.readyResolve = null; this.readyReject = null; return; }
    if ((message.event === 'result' || message.event === 'error') && message.id) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.event === 'error') pending.reject(new Error(message.error ?? 'studio process failed'));
      else pending.resolve(message.result);
    }
  }

  private fail(error: Error): void {
    this.readyReject?.(error);
    this.readyReject = null;
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }
}

export interface IsolatedStudioPlugin extends ElanousPlugin {
  readonly isolatedStudio: { readonly processPid: number | null; readonly lastResult: unknown; stop(): Promise<void> };
}

/** Create a host-side metadata proxy. The installed module is not imported in
 *  this process; its lifecycle runs only after the sandboxed child is opened. */
export function createIsolatedStudioPlugin(manifest: PluginManifest, pluginDir: string, entry: string): IsolatedStudioPlugin {
  const runtime = new IsolatedStudioRuntime(pluginDir, entry);
  const isolated = {
    processPid: null as number | null,
    lastResult: undefined as unknown,
    stop: () => runtime.stop(),
  };
  const plugin = {
    name: manifest.id,
    version: manifest.version,
    description: manifest.description ?? '',
    initialState: () => ({}),
    panes: {},
    async onActivate(ctx: PluginContext) {
      const result = await runtime.activate(ctx.state);
      isolated.processPid = runtime.pid;
      isolated.lastResult = result;
    },
    async onDeactivate() { await runtime.stop(); },
    isolatedStudio: isolated,
  } as IsolatedStudioPlugin;
  return plugin;
}

export function isIsolatedStudioPlugin(plugin: ElanousPlugin): plugin is IsolatedStudioPlugin {
  return 'isolatedStudio' in plugin;
}
