import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { SubscriptionCli, type CliPolicy, type SpawnCli } from './subscription-cli.js';

export interface KeyStore {
  get(slot: string): Promise<string | null | undefined>;
  set(slot: string, value: string): Promise<void>;
}

type Account = { plan?: string; credits?: number };
export type CheckResult = ({ ok: true; mode?: 'subscription' } & Account) | { ok: false; reason: string; installCommand?: string; loginCommand?: string };
type Operation = 'image' | 'video' | 'glb';

export interface HiggsfieldPolicy {
  cli: CliPolicy;
  apiBase: string;
  estimatePath: string;
  estimatePrompt: string;
  statusPrefix: string;
  statusSuffix: string;
  uploadPath: string;
  requestTimeoutMs: number;
  pollIntervalMs: number;
  maxPolls: number;
  orders: { keep_hours: number; tries: number; clock_slack_s: number };
  maxMetadataBytes: number;
  maxInputBytes: number;
  maxResultBytes: number;
  maxReferences: number;
  image: { path: string; defaultSize: string; sizes: string[]; quality: string };
  video: { path: string; resolution: string; usd_per_second: number; defaultSeconds: number; durations: number[] };
  seatVideo: { path: string; resolution: string; defaultSeconds: number; durations: number[] };
  glbPath: string | null;
  extensions: string[];
}

export function loadHiggsfieldPolicy(): HiggsfieldPolicy {
  return parse(readFileSync(new URL('../../../graphs/policies/higgsfield.yaml', import.meta.url), 'utf8'));
}

export interface HiggsfieldOptions {
  keyStore: KeyStore;
  fetch?: (url: URL, init: RequestInit) => Promise<Response>;
  policy?: HiggsfieldPolicy;
  mode?: 'api-key' | 'subscription';
  spawnCli?: SpawnCli;
}

export class HiggsfieldFailure extends Error {}

export function failureReason(error: unknown): string {
  return error instanceof HiggsfieldFailure ? error.message : 'provider-unavailable';
}

export function limit(value: number): number {
  // Node timers and typed arrays both accept values within the signed 32-bit range.
  return Number.isFinite(value) ? Math.min(0x7fff_ffff, Math.max(1, Math.trunc(value))) : 1;
}

export async function readLimited(response: Response, max: number): Promise<Buffer> {
  const body = response.body;
  if (!body) throw new HiggsfieldFailure('invalid-response');
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let done = false;
  try {
    if (Number(response.headers.get('content-length')) > max) throw new HiggsfieldFailure('file-too-large');
    for (;;) {
      const read = await reader.read();
      if (read.done) {
        done = true;
        return Buffer.concat(chunks, size);
      }
      size += read.value.byteLength;
      if (size > max) throw new HiggsfieldFailure('file-too-large');
      chunks.push(read.value);
    }
  } finally {
    if (!done) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export class HiggsfieldAuth {
  readonly policy: HiggsfieldPolicy;
  readonly mode: 'api-key' | 'subscription';
  readonly #options: HiggsfieldOptions;
  readonly #cli: SubscriptionCli;

  constructor(options: HiggsfieldOptions) {
    this.#options = options;
    this.policy = options.policy ?? loadHiggsfieldPolicy();
    this.mode = options.mode ?? 'api-key';
    this.#cli = new SubscriptionCli(this.policy, options.spawnCli);
  }

  async connectApiKey(key: string): Promise<CheckResult> {
    try {
      const credential = key.trim();
      if (!credential || /[^!-~]/.test(credential)) throw new HiggsfieldFailure('invalid-credentials');
      const check = await this.#checkKey(credential);
      await this.#options.keyStore.set('higgsfield/api-key', credential);
      return check;
    } catch (error) {
      return { ok: false, reason: failureReason(error) };
    }
  }

  async connectSubscription(signal?: AbortSignal): Promise<CheckResult> {
    try {
      await this.#cli.login(signal);
      return await this.#checkSubscription();
    } catch (error) {
      return this.#checkFailure(error);
    }
  }

  async check(): Promise<CheckResult> {
    try {
      return this.mode === 'api-key' ? await this.#checkKey(await this.#credential()) : await this.#checkSubscription();
    } catch (error) {
      return this.#checkFailure(error);
    }
  }

  /** Query this model's price without submitting a generation job. */
  async estimate(operation: 'image' | 'video', input: Record<string, unknown>): Promise<number | null> {
    if (this.mode !== 'api-key') return null;
    try {
      const path = this.policy[operation].path;
      const result = await this.#json(await this.#credential(), `/estimate${path}`, input);
      const value = result.usd;
      if (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value)) return null;
      const price = Number(value);
      return Number.isFinite(price) && price > 0 ? price : null;
    } catch { return null; }
  }

  /** What a clip of this length costs on the subscription, in credits; nothing is made. */
  async credits(seconds: number): Promise<number | null> {
    return this.mode === 'subscription' ? this.#cli.credits(seconds) : null;
  }

  #checkFailure(error: unknown): CheckResult {
    const reason = failureReason(error);
    if (reason === 'cli-install-required') return { ok: false, reason, installCommand: this.policy.cli.installCommand };
    if (reason === 'login-interaction-required') {
      return { ok: false, reason, loginCommand: 'higgsfield auth login' };
    }
    return { ok: false, reason };
  }

  async #checkSubscription(): Promise<CheckResult> {
    await this.#cli.check();
    return { ok: true, mode: 'subscription' };
  }

  async #checkKey(key: string): Promise<CheckResult> {
    const result = await this.#json(key, this.policy.estimatePath, {
      prompt: this.policy.estimatePrompt,
    });
    if (typeof result.usd !== 'string' || !/^\d+(\.\d+)?$/.test(result.usd)) {
      throw new HiggsfieldFailure('invalid-response');
    }
    return { ok: true };
  }

  async #credential(): Promise<string> {
    const credential = await this.#options.keyStore.get('higgsfield/api-key');
    if (!credential) throw new HiggsfieldFailure('not-connected');
    return credential;
  }

  signal(): AbortSignal {
    return AbortSignal.timeout(limit(this.policy.requestTimeoutMs));
  }

  async session<T>(run: (session: {
    /** The number of an order that was sent but never answered to us; undefined = the supplier does not know it, null = the supplier cannot be asked. */
    find(input: Record<string, unknown>, asked: string): Promise<string | undefined | null>;
    submit(operation: Operation, path: string, input: Record<string, unknown>, cliRefs: (string | Blob)[]): Promise<unknown>;
    status(id: string, url: unknown, operation?: Operation): Promise<unknown>;
    upload(data: Blob): Promise<string>;
    download(url: string): Promise<Response>;
    containsSecret(value: string | Buffer): boolean;
  }) => Promise<T>): Promise<T> {
    const secret = this.mode === 'api-key' ? await this.#credential() : undefined;
    const containsSecret = (value: string | Buffer) =>
      secret !== undefined && (value.includes(secret) || value.includes(encodeURIComponent(secret)));
    const external = (url: string, init: RequestInit = {}) => {
      if (containsSecret(url)) throw new HiggsfieldFailure('invalid-response');
      return this.#request(new URL(url), init);
    };
    return run({
      submit: (operation, path, input, cliRefs) => secret !== undefined
        ? this.#json(secret, path, input)
        : this.#cli.order(operation, input, cliRefs, external),
      find: async (input, asked) => secret === undefined ? this.#cli.find(String(input.prompt), asked) : null,
      status: (id, url, operation = 'video') => {
        if (secret === undefined) return this.#cli.result(operation, id);
        const path = `${this.policy.statusPrefix}${encodeURIComponent(id)}${this.policy.statusSuffix}`;
        if (url !== new URL(path, this.policy.apiBase).href || containsSecret(String(url))) {
          throw new HiggsfieldFailure('invalid-response');
        }
        return this.#json(secret, String(url));
      },
      upload: async data => {
        if (secret === undefined) throw new HiggsfieldFailure('unsupported-input');
        if (data.size > limit(this.policy.maxInputBytes)) throw new HiggsfieldFailure('file-too-large');
        const { upload_url, upload_headers, public_url } = await this.#json(secret, this.policy.uploadPath, {
          content_type: data.type,
        });
        if (typeof upload_url !== 'string' || typeof public_url !== 'string' || containsSecret(public_url)) {
          throw new HiggsfieldFailure('invalid-response');
        }
        const headers = new Headers(upload_headers as HeadersInit);
        for (const [name, value] of headers) {
          if (['authorization', 'cookie', 'proxy-authorization'].includes(name) || containsSecret(value)) {
            throw new HiggsfieldFailure('invalid-response');
          }
        }
        const response = await external(upload_url, { method: 'PUT', body: data, headers });
        void response.body?.cancel().catch(() => {});
        return public_url;
      },
      download: url => external(url),
      containsSecret,
    });
  }

  async #json(key: string, path: string, body?: Record<string, unknown>): Promise<Record<string, unknown>> {
    const base = new URL(this.policy.apiBase);
    const url = new URL(path, base);
    if (url.origin !== base.origin) throw new HiggsfieldFailure('invalid-response');
    const response = await this.#request(url, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Key ${key}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const result: unknown = JSON.parse((await readLimited(response, limit(this.policy.maxMetadataBytes))).toString());
    if (typeof result !== 'object' || result === null || Array.isArray(result)) throw new HiggsfieldFailure('invalid-response');
    return result as Record<string, unknown>;
  }

  async #request(url: URL, init: RequestInit): Promise<Response> {
    if (url.protocol !== 'https:' || url.username || url.password) throw new HiggsfieldFailure('invalid-response');
    const response = await (this.#options.fetch ?? fetch)(url, {
      ...init, redirect: 'error', credentials: 'omit', signal: this.signal(),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 401 || response.status === 403) throw new HiggsfieldFailure('invalid-credentials');
      if (response.status === 429) throw new HiggsfieldFailure('rate-limited');
      // A supplier in trouble may have taken the order all the same; a refusal is a clear no.
      throw new HiggsfieldFailure(response.status >= 500 ? 'provider-unavailable' : 'provider-rejected'); // not-policy: HTTP server errors
    }
    return response;
  }
}
