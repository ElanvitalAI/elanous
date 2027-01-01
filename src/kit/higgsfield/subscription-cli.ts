import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { HiggsfieldFailure, limit, readLimited, type HiggsfieldPolicy } from './auth.js';
import { customerCliEnv } from '../customer-cli-env.js';

export interface CliPolicy {
  executable: string;
  windowsExecutable: string;
  windowsShim: string;
  npmManifest: string;
  nodeExecutable: string;
  installCommand: string;
  status: string[];
  login: string[];
  generate: string[];
  price: string[];
  priceForm: string[];
  createForm: string[];
  result: string[];
  resultForm: string[];
  look: string[];
  recent: string[];
  lookForm: string[];
  failed: string[];
  loginTimeoutMs: number;
  generationTimeoutMs: number;
  promptFlag: string;
  inputExtensions: Record<string, string>;
  defaultInputExtension: string;
  image: { model: string; resolutionFlag: string; referenceFlag: string };
  video: CliVideo;
  /** The model film shots are made with; the booth's tour keeps `video`. */
  filmVideo: CliVideo;
}
type CliVideo = { model: string; args: string[]; durationFlag: string; referenceFlag: string };

export type SpawnCli = (request: {
  policy: CliPolicy;
  args: string[];
  signal: AbortSignal;
  capture: boolean;
  maxBytes: number;
  env?: Record<string, string>;
}) => Promise<{ code: number | null; stdout: string } | null>;

async function resolveCommand(policy: CliPolicy): Promise<string[] | undefined> {
  if (process.platform !== 'win32') return [policy.executable];

  for (const folder of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const directory = folder.replace(/^"|"$/g, '');
    const executable = join(directory, policy.windowsExecutable);
    if (await access(executable).then(() => true, () => false)) return [executable];
    if (!await access(join(directory, policy.windowsShim)).then(() => true, () => false)) continue;

    // Run the npm shim's declared entry with Node so prompts never pass through cmd.exe.
    const manifest = join(directory, policy.npmManifest);
    const { bin } = JSON.parse(await readFile(manifest, 'utf8'));
    const entry = typeof bin === 'string' ? bin : bin?.[policy.executable];
    if (typeof entry === 'string') return [policy.nodeExecutable, resolve(dirname(manifest), entry)];
  }
}

const spawnCli: SpawnCli = async ({ policy, args, signal, capture, maxBytes, env }) => {
  const command = await resolveCommand(policy);
  if (!command) return null;
  const [file, ...prefix] = command;
  // OAuth may require a browser/device code and terminal input. Never swallow its
  // instructions or let a headless process hang waiting for an unseen user.
  if (!capture && (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY)) {
    throw new HiggsfieldFailure('login-interaction-required');
  }
  return new Promise((resolveResult, reject) => {
    const child = spawn(file, [...prefix, ...args], {
      signal, windowsHide: true, env: env as NodeJS.ProcessEnv | undefined,
      stdio: capture ? ['ignore', 'pipe', 'ignore'] : 'inherit',
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    child.stdout?.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        child.kill();
        reject(new HiggsfieldFailure('invalid-response'));
      } else {
        chunks.push(chunk);
      }
    });
    child.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' && !prefix.length) resolveResult(null);
      else reject(new HiggsfieldFailure('cli-failed'));
    });
    child.once('close', code => resolveResult({ code, stdout: Buffer.concat(chunks).toString('utf8') }));
  });
};

function json(stdout: string): unknown {
  try { return JSON.parse(stdout); } catch { return undefined; } // Provider output is never included in errors.
}

function jsonRecord(stdout: string): Record<string, unknown> {
  const result = json(stdout);
  if (result && typeof result === 'object' && !Array.isArray(result)) return result as Record<string, unknown>;
  throw new HiggsfieldFailure('invalid-response');
}

/** The CLI answers some questions with one job and some with a list of them. */
const jobs = (stdout: string): unknown[] => { const said = json(stdout); return Array.isArray(said) ? said : said ? [said] : []; };

export class SubscriptionCli {
  constructor(private readonly policy: HiggsfieldPolicy, private readonly spawn: SpawnCli = spawnCli) {}

  async #run(args: string[], signal: AbortSignal, capture = true) {
    const result = await this.spawn({
      policy: this.policy.cli,
      args,
      signal,
      capture,
      maxBytes: limit(this.policy.maxMetadataBytes),
      env: customerCliEnv(process.env, 'higgsfield'),
    });
    if (!result) throw new HiggsfieldFailure('cli-install-required');
    return result;
  }

  async login(cancel?: AbortSignal): Promise<void> {
    const { cli } = this.policy;
    const timeout = AbortSignal.timeout(limit(cli.loginTimeoutMs));
    const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
    try {
      signal.throwIfAborted();
      const result = await this.#run(cli.login, signal, false);
      if (result.code !== 0) throw new HiggsfieldFailure('login-failed');
    } catch (error) {
      if (cancel?.aborted) throw new HiggsfieldFailure('login-cancelled');
      if (timeout.aborted) throw new HiggsfieldFailure('login-timeout');
      throw error;
    }
  }

  async check(): Promise<void> {
    const result = await this.#run(this.policy.cli.status, AbortSignal.timeout(limit(this.policy.requestTimeoutMs)));
    if (result.code !== 0) throw new HiggsfieldFailure('cli-status-failed');
    const status = jsonRecord(result.stdout);
    const connected = status.logged_in ?? status.authenticated ??
      (typeof status.email === 'string' && status.email.length > 0);
    if (connected !== true) throw new HiggsfieldFailure('not-connected');
  }

  /** Credits one clip of this length costs, as the supplier says now; null = it does not say. */
  async credits(seconds: number): Promise<number | null> {
    const { cli, estimatePrompt } = this.policy;
    const args = [...cli.price, cli.video.model, cli.promptFlag, estimatePrompt, ...cli.video.args, cli.video.durationFlag, String(seconds), ...cli.priceForm];
    try {
      const result = await this.#run(args, AbortSignal.timeout(limit(this.policy.requestTimeoutMs)));
      const value = result.code === 0 ? jsonRecord(result.stdout).credits : undefined;
      return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
    } catch { return null; }
  }

  /** Orders one job and answers with its number at once; the job is not waited for here. */
  async order(
    operation: 'image' | 'video' | 'glb',
    input: Record<string, unknown>,
    refs: (string | Blob)[],
    fetchInput: (url: string) => Promise<Response>,
  ): Promise<unknown> {
    if (operation === 'glb') return { status: 'unsupported' };
    const { cli } = this.policy;
    const dir = refs.length ? await mkdtemp(join(tmpdir(), 'higgsfield-input-')) : undefined;
    try {
      const args = [...cli.generate, cli[operation].model, cli.promptFlag, String(input.prompt)];
      if (operation === 'image') args.push(cli.image.resolutionFlag, String(input.resolution));
      else args.push(...cli.video.args, cli.video.durationFlag, String(input.duration));
      for (const ref of refs) {
        const maxBytes = limit(this.policy.maxInputBytes);
        if (ref instanceof Blob && ref.size > maxBytes) throw new HiggsfieldFailure('file-too-large');
        const response = typeof ref === 'string' ? await fetchInput(ref) : new Response(ref);
        const bytes = await readLimited(response, maxBytes);
        const contentType = response.headers.get('content-type')?.split(';', 1)[0] ?? '';
        const extension = Object.hasOwn(cli.inputExtensions, contentType)
          ? cli.inputExtensions[contentType] : cli.defaultInputExtension;
        const file = join(dir!, `${crypto.randomUUID()}.${extension}`);
        await writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
        args.push(cli[operation].referenceFlag, file);
      }
      const result = await this.#run([...args, ...cli.createForm], AbortSignal.timeout(limit(cli.generationTimeoutMs))).catch(error => {
        // Without the program nothing was ordered; a line that broke says nothing about the order.
        throw error instanceof HiggsfieldFailure && error.message === 'cli-install-required' ? error : new HiggsfieldFailure('still-making');
      });
      if (result.code !== 0) throw new HiggsfieldFailure('job-failed');
      const said = jobs(result.stdout)[0];
      const id = typeof said === 'string' ? said : (said as { id?: unknown } | undefined)?.id;
      if (said && typeof said === 'object' && 'result_url' in said && said.result_url) return this.#told(operation, said);
      // Something was ordered, but its number was not understood: it is looked for, not ordered again.
      if (typeof id !== 'string' || !id) throw new HiggsfieldFailure('still-making');
      return { status: 'queued', request_id: id };
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  }

  /** Waits for one ordered job. A wait that ends early says nothing about the job, so the job itself is asked. */
  async result(operation: 'image' | 'video' | 'glb', id: string): Promise<unknown> {
    const { cli } = this.policy;
    const waited = await this.#run([...cli.result, id, ...cli.resultForm], AbortSignal.timeout(limit(cli.generationTimeoutMs))).catch(() => undefined);
    const job = waited?.code === 0 ? jobs(waited.stdout)[0] : jobs((await this.#run([...cli.look, id, ...cli.lookForm],
      AbortSignal.timeout(limit(this.policy.requestTimeoutMs))).catch(() => undefined))?.stdout ?? '')[0];
    return this.#told(operation, job);
  }

  /** An order whose answer never came: the newest job with the same words, made since it was asked; null = the list cannot be read. */
  async find(prompt: string, asked: string): Promise<string | undefined | null> {
    const { cli, orders } = this.policy;
    const result = await this.#run([...cli.recent, ...cli.lookForm], AbortSignal.timeout(limit(this.policy.requestTimeoutMs))).catch(() => undefined);
    if (result?.code !== 0) return null;
    const since = Date.parse(asked) - orders.clock_slack_s * 1000;
    const found = (jobs(result.stdout) as { id?: unknown; created_at?: unknown; params?: { prompt?: unknown } }[])
      .find(job => job?.params?.prompt === prompt && Date.parse(String(job.created_at)) >= since);
    return typeof found?.id === 'string' ? found.id : undefined;
  }

  #told(operation: 'image' | 'video' | 'glb', job: unknown): unknown {
    const { status, result_url: url } = (job ?? {}) as { status?: unknown; result_url?: unknown };
    if (this.policy.cli.failed.includes(String(status))) throw new HiggsfieldFailure('job-failed');
    if ((status !== undefined && status !== 'completed') || typeof url !== 'string' || !url) throw new HiggsfieldFailure('still-making');
    return operation === 'image' ? { status: 'completed', images: [{ url }] } : { status: 'completed', video: { url } };
  }
}
