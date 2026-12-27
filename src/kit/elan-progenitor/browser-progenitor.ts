import { spawn, type ChildProcess } from 'node:child_process';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { constants, readFileSync } from 'node:fs';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WorkerRegistryStore } from '../../nexus/worker-registry/store.js';
import { CHROME_NO_KEYCHAIN_FLAGS } from '../../browser-cdp/chrome-flags.js';
import { lineageTarget } from '../elan-stem/index.js';

export interface BrowserPolicy {
  hosts: readonly string[];
  refuseHosts: readonly string[];
  min: number;
  max: number;
  idleMinutes: number;
  requestWeight: number;
}

export function loadBrowserPolicy(): BrowserPolicy {
  const p = readGraphFile(fileURLToPath(new URL('../../../graphs/elans/hematopoiesis.yaml', import.meta.url)));
  return {
    hosts: p.pool.hosts,
    refuseHosts: p.pool.refuse_hosts,
    min: p.progenitors.browser.min,
    max: p.progenitors.browser.max,
    idleMinutes: p.cytokines.idle_zero_minutes,
    requestWeight: p.cytokines.signals.browser.browser_requests,
  };
}

function eligible(hostClass: string, p: BrowserPolicy): boolean {
  return p.hosts.includes(hostClass) && !p.refuseHosts.includes(hostClass);
}

export function plan(
  signal: { browser_requests: number; idleMinutes: number },
  current: { count: number; busy: number; hostClass: string; hostRoom: number; budgetRoom: number },
  policy: BrowserPolicy,
) {
  // Room is remaining capacity. Pending requests exclude already claimed jobs. The arithmetic is the pool planner's one lineage rule
  // (kit/elan-stem lineageTarget · ELAN-HSC-POOL) — the browser lineage no longer keeps its own copy.
  const { count, busy, hostRoom, budgetRoom } = current;
  return lineageTarget({
    min: policy.min, max: policy.max, requests: Math.ceil(Math.max(0, signal.browser_requests) * policy.requestWeight),
    idleMinutes: signal.idleMinutes, idleZeroMinutes: policy.idleMinutes, count, busy, hostRoom, budgetRoom, eligible: eligible(current.hostClass, policy),
  });
}

/** The host caller supplies Chrome inventory and classification from world facts. */
export interface BrowserHostFacts {
  hostClass: string;
  chrome?: { binary: string; version: string };
}

export interface WarmBrowser {
  profileDir: string;
  version: string;
  endpoint?: string;
  release(): Promise<void>;
}

type ProbeFailure = {
  ok: false;
  code: 'ineligible-host' | 'chrome-missing' | 'probe-failed';
  reason: string;
};
export type BrowserProbe = { ok: true; browser: WarmBrowser } | ProbeFailure;

export class BrowserPrepareError extends Error {
  constructor(readonly failure: ProbeFailure) {
    super(failure.reason);
    this.name = 'BrowserPrepareError';
  }
}

interface BrowserProbeRuntime {
  accessBinary(binary: string): Promise<void>;
  createProfile(): Promise<string>;
  readActivePort(profileDir: string): Promise<string>;
  removeProfile(profileDir: string): Promise<void>;
  spawnChrome(binary: string, args: string[], profileDir: string): ChildProcess;
  killChrome(pid: number): void;
  fetchDevTools(url: string, init: RequestInit): Promise<Response>;
}

const localRuntime: BrowserProbeRuntime = {
  accessBinary: binary => access(binary, constants.X_OK),
  createProfile: () => mkdtemp(join(tmpdir(), 'elanous-browser-')),
  readActivePort: profileDir => readFile(join(profileDir, 'DevToolsActivePort'), 'utf8'),
  removeProfile: profileDir => rm(profileDir, { recursive: true, force: true }),
  spawnChrome: (binary, args, profileDir) => spawn(binary, args, {
    env: { HOME: profileDir, PATH: process.env.PATH, NODE_ENV: 'production' },
    detached: true, stdio: 'ignore',
  }),
  killChrome: pid => { process.kill(-pid, 'SIGKILL'); },
  fetchDevTools: (url, init) => fetch(url, init),
};

export async function probe(
  facts: BrowserHostFacts,
  policy: BrowserPolicy,
  signal: AbortSignal,
  overrides?: Partial<BrowserProbeRuntime>,
): Promise<BrowserProbe> {
  if (!eligible(facts.hostClass, policy)) {
    return { ok: false, code: 'ineligible-host', reason: 'Host is ineligible for browser workers' };
  }
  const chrome = facts.chrome;
  if (!chrome?.binary || !chrome.version) {
    return { ok: false, code: 'chrome-missing', reason: 'Chrome binary or version missing from world facts' };
  }
  const runtime = { ...localRuntime, ...overrides };
  try {
    await runtime.accessBinary(chrome.binary);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'chrome-missing' : 'probe-failed';
    return { ok: false, code, reason: error instanceof Error ? error.message : String(error) };
  }

  const extension = fileURLToPath(new URL('../../../apps/browser-extension/', import.meta.url));
  let profileDir: string | undefined;
  let child: ChildProcess | undefined;
  let exited: Promise<void> | undefined;
  let stopped = false;
  const release = async () => {
    if (child?.pid && !stopped) {
      try {
        runtime.killChrome(child.pid);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
      stopped = true;
    }
    await exited;
    if (profileDir) await runtime.removeProfile(profileDir);
  };

  try {
    const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
    const worker = manifest.background.service_worker;
    await access(join(extension, worker), constants.R_OK);
    signal.throwIfAborted();
    profileDir = await runtime.createProfile();
    const spawned = runtime.spawnChrome(chrome.binary, [
      '--headless=new', '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1',
      `--user-data-dir=${profileDir}`, `--disable-extensions-except=${extension}`, `--load-extension=${extension}`,
      '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync',
      ...CHROME_NO_KEYCHAIN_FLAGS, 'about:blank',
    ], profileDir);
    child = spawned;
    let spawnError: Error | undefined;
    exited = new Promise(resolve => {
      spawned.once('error', error => { spawnError = error; });
      spawned.once('close', () => resolve());
    });
    while (!signal.aborted && !spawnError && spawned.exitCode === null && spawned.signalCode === null) {
      const activePort = await runtime.readActivePort(profileDir).catch(() => '');
      const port = activePort.split('\n')[0];
      if (/^\d+$/.test(port)) {
        const endpoint = `http://127.0.0.1:${port}`;
        const targets: Array<{ type: string; url: string }> =
          await runtime.fetchDevTools(`${endpoint}/json/list`, { signal }).then(r => r.json()).catch(() => []);
        if (Array.isArray(targets) && targets.some(target => target.type === 'service_worker'
          && target.url.startsWith('chrome-extension://')
          && target.url.endsWith(`/${worker}`))) {
          const product = await runtime.fetchDevTools(`${endpoint}/json/version`, { signal }).then(r => r.json());
          const version = /\/([\d.]+)$/.exec(product.Browser)?.[1];
          if (!version) throw new Error('Chrome did not report a version');
          signal.throwIfAborted();
          if (spawnError || spawned.exitCode !== null || spawned.signalCode !== null) break;
          return { ok: true, browser: { profileDir, version, endpoint, release } };
        }
      }
      await Bun.sleep(50);
    }
    throw spawnError ?? new Error('Chrome or the companion extension did not become ready');
  } catch (error) {
    await release();
    return { ok: false, code: 'probe-failed', reason: error instanceof Error ? error.message : String(error) };
  }
}

type BrowserEvent = 'warming' | 'ready' | 'claimed' | 'cooling' | 'released' | 'failed';
type Claim = Omit<WarmBrowser, 'release'>;
type Pending = { id: string; resolve(claim: Claim): void; reject(error: unknown): void };

export interface BrowserActorOptions {
  id: string;
  facts: BrowserHostFacts;
  policy: BrowserPolicy;
  store: WorkerRegistryStore;
  placement?: { host?: string; owner?: string };
  runtime?: Partial<BrowserProbeRuntime>;
}

interface BrowserActorRegistry {
  register(id: string): void;
  event(id: string, state: BrowserEvent, detail?: string): void;
  unregister(id: string): void;
}

/** Project warm actors into the existing worker roster and replayable watch log. */
function browserActorRegistry(
  store: WorkerRegistryStore,
  placement: { host?: string; owner?: string },
): BrowserActorRegistry {
  return {
    register(id) {
      store.registerWorker({ id, ...placement, kind: 'browser', bindings: ['msg-store'] });
    },
    event(id, event, detail) {
      if (event === 'ready') store.setActualState(id, 'idle');
      if (event === 'claimed' || event === 'cooling') store.setActualState(id, 'working');
      if (event === 'released') store.setActualState(id, 'done');
      if (event === 'failed') store.setActualState(id, 'failed');
      store.appendEvent({ workerId: id, type: 'output', detail: JSON.stringify({ event, detail }) });
    },
    unregister(id) { store.deleteWorker(id); },
  };
}

export class BrowserProgenitor {
  private browser?: WarmBrowser;
  private warming?: Promise<void>;
  private cooling?: Promise<void>;
  private claimed?: string;
  private retiring = false;
  private pending: Pending[] = [];

  private readonly actors: BrowserActorRegistry;

  constructor(private readonly options: BrowserActorOptions) {
    this.actors = browserActorRegistry(options.store, options.placement ?? {});
  }

  private async prepare(): Promise<WarmBrowser> {
    const { facts, policy, runtime } = this.options;
    const result = await probe(facts, policy, AbortSignal.timeout(15_000), runtime);
    if (!result.ok) throw new BrowserPrepareError(result);
    return result.browser;
  }

  /** Apply demand to this actor slot. The caller supplies remaining host and budget room. */
  async reconcile(signal: Parameters<typeof plan>[0], room: { hostRoom: number; budgetRoom: number }) {
    const decision = plan(signal, {
      ...room,
      hostClass: this.options.facts.hostClass,
      count: this.browser || this.warming ? 1 : 0,
      busy: this.claimed === undefined ? 0 : 1,
    }, { ...this.options.policy, max: Math.min(1, this.options.policy.max) });
    if (decision.grow > 0) await this.warm();
    if (decision.cool > 0) await this.release();
    return decision;
  }

  warm(): Promise<void> {
    if (this.retiring) return this.cool().then(() => this.warm());
    if (this.warming) return this.warming;
    if (this.browser) return Promise.resolve();
    this.warming = this.start().finally(() => { this.warming = undefined; });
    return this.warming;
  }

  private async start(): Promise<void> {
    const { id } = this.options;
    const { actors } = this;
    try {
      actors.event(id, 'warming');
      this.browser = await this.prepare();
      actors.register(id);
      actors.event(id, 'ready');
      this.assign();
    } catch (error) {
      for (const request of this.pending.splice(0)) request.reject(error);
      if (this.browser) {
        await this.browser.release();
        this.browser = undefined;
        actors.unregister(id);
      }
      actors.event(id, 'failed', String(error));
      throw error;
    }
  }

  inbox(command: { type: 'claim'; requestId: string }): Promise<Claim>;
  inbox(command: { type: 'release'; requestId: string }): Promise<void>;
  inbox(command: { type: 'claim' | 'release'; requestId: string }): Promise<Claim | void> {
    if (command.type === 'release') {
      if (this.claimed !== command.requestId) return Promise.reject(new Error('Request does not own this browser'));
      return this.cool().then(() => this.pending.length ? this.warm() : undefined);
    }
    if (this.claimed === command.requestId || this.pending.some(request => request.id === command.requestId)) {
      return Promise.reject(new Error('Request already has an active claim'));
    }
    return new Promise<Claim>((resolve, reject) => {
      this.pending.push({ id: command.requestId, resolve, reject });
      void this.warm().then(() => this.assign()).catch(error => {
        this.pending = this.pending.filter(request => request.resolve !== resolve);
        reject(error);
      });
    });
  }

  private assign(): void {
    if (!this.browser || this.claimed !== undefined || this.retiring) return;
    const request = this.pending[0];
    if (!request) return;
    const { profileDir, version, endpoint } = this.browser;
    this.actors.event(this.options.id, 'claimed', request.id);
    this.pending.shift();
    this.claimed = request.id;
    request.resolve({ profileDir, version, endpoint });
  }

  /** Administrative idle cooldown. A claimed browser must be released through its inbox. */
  async release(): Promise<void> {
    if (this.warming) await this.warming;
    if (this.claimed !== undefined) throw new Error('Browser is claimed');
    await this.cool();
  }

  private cool(): Promise<void> {
    if (this.cooling) return this.cooling;
    const browser = this.browser;
    if (!browser) return Promise.resolve();
    const { id } = this.options;
    const { actors } = this;
    this.retiring = true;
    this.cooling = Promise.resolve().then(async () => {
      try {
        actors.event(id, 'cooling');
      } finally {
        await browser.release();
        this.browser = undefined;
        this.claimed = undefined;
        this.retiring = false;
        try { actors.event(id, 'released'); } finally { actors.unregister(id); }
      }
    }).catch(error => {
      for (const request of this.pending.splice(0)) request.reject(error);
      throw error;
    }).finally(() => { this.cooling = undefined; });
    return this.cooling;
  }
}
