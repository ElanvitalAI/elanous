import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { win32 } from 'node:path';
import { killTree, treeOptions, type ProcessTreeDeps } from '../../platform/process-tree.js';
import { SERVICE_KEY_CATALOG } from '../../setup/service-key-catalog.js';
import { parseProviderPickPolicy } from '../provider-pick/model.js';
import rawProviderPick from '../../../graphs/policies/provider-pick.yaml';

const providerKeyNames = new Set([
  ...SERVICE_KEY_CATALOG.filter(item => item.kind === 'api-key').flatMap(item => item.envNames),
  ...Object.values(parseProviderPickPolicy(rawProviderPick).capabilities).flatMap(cap => cap.providers.flatMap(provider => provider.keyRef ? [provider.keyRef] : [])),
].filter(name => !name.startsWith('ELANOUS_')).map(name => name.toUpperCase()));

/** Provider env variables stripped so Codex CLI always uses the customer's ChatGPT subscription. */
export const CODEX_STRIP_ENV = ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL'] as const;

/** CLI flags that force ChatGPT subscription login on OpenAI. */
export const CODEX_CHATGPT_CONFIG_ARGS = [
  '-c',
  'forced_login_method="chatgpt"',
  '-c',
  'model_provider="openai"',
] as const;

export const CODEX_LOGIN_STATUS_ARGS = ['login', 'status'] as const;
const LOGGED_IN_CHATGPT = /logged in using chatgpt/i;

export type CodexLoginStatus = 'logged-in' | 'login' | 'missing' | 'cancelled';

export type CodexExecOptions = {
  cwd?: string;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
};

export type CodexExecFn = (
  file: string,
  args: readonly string[],
  options: CodexExecOptions,
) => Promise<{ stdout: string; stderr: string }>;

function winValue(env: NodeJS.ProcessEnv, name: string) {
  return env[Object.keys(env).find((key) => key.toUpperCase() === name) ?? name];
}

function isRegularFile(path: string) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Only the host adapter probes disk. Inject a file predicate for another platform. */
export function resolveCodexExecutable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  isFile = isRegularFile,
): string {
  const command = env.ELANOUS_BOOTH_CODEX_BIN?.trim() || 'codex';
  if (platform !== 'win32') return command;
  const name = command.replace(/^"(.*)"$/, '$1');
  const extensions = win32.extname(name) ? [''] : (winValue(env, 'PATHEXT') ?? '')
    .toLowerCase().split(';').filter((ext) => /^\.(exe|cmd|bat|com)$/.test(ext));
  const paths = /[\\/:]/.test(name) ? [name] : (winValue(env, 'PATH') ?? '').split(';')
    .map((dir) => dir.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean).map((dir) => win32.join(dir, name));
  for (const path of paths) {
    for (const ext of extensions) if (isFile(path + ext)) return path + ext;
  }
  return name;
}

function shimCommand(file: string, args: readonly string[], env: NodeJS.ProcessEnv) {
  const root = winValue(env, 'SYSTEMROOT');
  if (!root || !win32.isAbsolute(root)) throw Error('Missing Windows system root');
  // Both callers use "exec ... -- prompt". Keep arbitrary multiline text off cmd.exe's command line.
  const stdin = args.at(-2) === '--' && args.includes('exec') ? args.at(-1) : undefined;
  const words = [file, ...(stdin === undefined ? args : [...args.slice(0, -1), '-'])];
  const quoted = words.map((word) => {
    // TOML literal strings avoid nested double quotes in the two fixed -c settings.
    if ((CODEX_CHATGPT_CONFIG_ARGS as readonly string[]).includes(word)) word = word.replaceAll('"', "'");
    if (/["%\r\n\0]/.test(word)) throw Error('Unsafe Codex shim argument');
    return '"' + word + '"';
  });
  return {
    file: win32.join(root, 'System32', 'cmd.exe'),
    args: ['/d', '/v:off', '/s', '/c', '"' + quoted.join(' ') + '"'],
    stdin,
    windowsVerbatimArguments: true,
  };
}

export function createCodexExec(deps: ProcessTreeDeps = {}): CodexExecFn {
  return async (file, args, { cwd, env, signal }) => {
    signal?.throwIfAborted();
    const shim = (deps.platform ?? process.platform) === 'win32' && /\.(cmd|bat)$/i.test(file)
      ? shimCommand(file, args, env) : undefined;
    const child = (deps.spawn ?? spawn)(shim?.file ?? file, shim?.args ?? [...args], {
      cwd, env, ...treeOptions(deps), windowsVerbatimArguments: shim?.windowsVerbatimArguments,
    });
    return new Promise((resolve, reject) => {
      let stopping = false;
      const stop = () => {
        if (stopping) return;
        stopping = true;
        killTree(child.pid, 'SIGKILL', { ...deps, fallback: () => child.kill('SIGKILL') });
      };
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      const collect = (chunks: Buffer[]) => {
        let size = 0;
        return (chunk: Buffer) => {
          if (stopping) return;
          size += chunk.length;
          if (size > 1024 * 1024) { // not-policy: preserve execFile's default maxBuffer per stream
            reject(Error('Codex maxBuffer exceeded'));
            stop();
          } else chunks.push(chunk);
        };
      };
      child.stdout!.on('data', collect(stdout));
      child.stderr!.on('data', collect(stderr));
      child.once('error', (error) => {
        signal?.removeEventListener('abort', stop);
        reject(error);
      });
      child.once('close', (code) => {
        signal?.removeEventListener('abort', stop);
        if (signal?.aborted) return reject(signal.reason);
        const output = { stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
        if (code !== 0) reject(Object.assign(Error('Codex exited'), { code, ...output }));
        else resolve(output);
      });
      signal?.addEventListener('abort', stop, { once: true });
      child.stdin!.on('error', (error) => {
        if (!stopping) {
          reject(error);
          stop();
        }
      });
      child.stdin!.end(shim?.stdin);
    });
  };
}

export const defaultCodexExec = createCodexExec();

/** Return a shallow copy of env with provider API keys and base URL removed. */
export function sanitizeCodexEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const key of Object.keys(env)) if (providerKeyNames.has(key.toUpperCase()) || (CODEX_STRIP_ENV as readonly string[]).includes(key.toUpperCase())) delete env[key];
  return env;
}

/** Determine whether `codex login status` output confirms a ChatGPT subscription login. */
export function isChatGptLoginOutput(stdout: string, stderr = ''): boolean {
  return LOGGED_IN_CHATGPT.test(stdout + stderr);
}

/** True when an exec error indicates the Codex executable itself could not be spawned. */
export function isCodexMissingError(error: unknown, signal?: AbortSignal): boolean {
  const err = error as NodeJS.ErrnoException | undefined;
  return err?.code === 'ENOENT' && !signal?.aborted && (err.syscall === undefined || err.syscall.startsWith('spawn '));
}

/** Run `codex login status` with forced ChatGPT config and sanitized env. */
export async function checkCodexLogin(options: {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  exec?: CodexExecFn;
} = {}): Promise<CodexLoginStatus> {
  const executable = resolveCodexExecutable(options.env);
  const env = sanitizeCodexEnv(options.env);
  const run = options.exec ?? defaultCodexExec;
  try {
    const { stdout, stderr } = await run(
      executable,
      [...CODEX_CHATGPT_CONFIG_ARGS, ...CODEX_LOGIN_STATUS_ARGS],
      { cwd: options.cwd, env, signal: options.signal },
    );
    return isChatGptLoginOutput(stdout, stderr) ? 'logged-in' : 'login';
  } catch (error) {
    if (options.signal?.aborted) return 'cancelled';
    if (isCodexMissingError(error, options.signal)) return 'missing';
    return 'login';
  }
}

/** Run Codex CLI with forced ChatGPT config and sanitized env. */
export function runCodexCli(
  args: readonly string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    exec?: CodexExecFn;
  } = {},
): Promise<{ stdout: string; stderr: string }> {
  const executable = resolveCodexExecutable(options.env);
  const env = sanitizeCodexEnv(options.env);
  const run = options.exec ?? defaultCodexExec;
  return run(executable, [...CODEX_CHATGPT_CONFIG_ARGS, ...args], {
    cwd: options.cwd,
    env,
    signal: options.signal,
  });
}
