import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { HiggsfieldFailure, limit, readLimited, type HiggsfieldPolicy } from './auth.js';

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
  wait: string[];
  loginTimeoutMs: number;
  generationTimeoutMs: number;
  promptFlag: string;
  inputExtensions: Record<string, string>;
  defaultInputExtension: string;
  image: { model: string; resolutionFlag: string; referenceFlag: string };
  video: { model: string; args: string[]; durationFlag: string; referenceFlag: string };
}

export type SpawnCli = (request: {
  policy: CliPolicy;
  args: string[];
  signal: AbortSignal;
  capture: boolean;
  maxBytes: number;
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

const spawnCli: SpawnCli = async ({ policy, args, signal, capture, maxBytes }) => {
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
      signal, windowsHide: true, stdio: capture ? ['ignore', 'pipe', 'ignore'] : 'inherit',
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

function jsonRecord(stdout: string): Record<string, unknown> {
  try {
    const result: unknown = JSON.parse(stdout);
    if (result && typeof result === 'object' && !Array.isArray(result)) return result as Record<string, unknown>;
  } catch {
    // Provider output is never included in errors.
  }
  throw new HiggsfieldFailure('invalid-response');
}

export class SubscriptionCli {
  constructor(private readonly policy: HiggsfieldPolicy, private readonly spawn: SpawnCli = spawnCli) {}

  async #run(args: string[], signal: AbortSignal, capture = true) {
    const result = await this.spawn({
      policy: this.policy.cli, args, signal, capture, maxBytes: limit(this.policy.maxMetadataBytes),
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

  async generate(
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
      const result = await this.#run([...args, ...cli.wait], AbortSignal.timeout(limit(cli.generationTimeoutMs)));
      if (result.code !== 0) throw new HiggsfieldFailure('job-failed');
      const { status, result_url: url } = jsonRecord(result.stdout);
      if (status !== undefined && status !== 'completed') throw new HiggsfieldFailure('job-failed');
      if (typeof url !== 'string') throw new HiggsfieldFailure('invalid-response');
      return operation === 'image'
        ? { status: 'completed', images: [{ url }] }
        : { status: 'completed', video: { url } };
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  }
}
