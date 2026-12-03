// DESKTOP-ZERO-SETUP-DAEMON (0.4.5 P0 UX) · `elanous secret shell-keys [--import <names>]` — the desktop app's one door to
// «keys you already exported in your shell». An app opened from the Dock/Start menu has no login-shell environment, so the
// keys a person keeps in ~/.zshrc (BRAVE_API_KEY, ELEVENLABS_API_KEY, OPENAI_API_KEY…) never reach Elanous. This command
// reads the login shell's environment itself, so values never pass through the desktop app:
//   (no flag)          → JSON {found:[names]} — catalogued key names set in the login shell and not yet in the secret store.
//   --import A,B       → saves exactly those names (each must be in `found`) into the secret store, and provider keys also
//                        into the daemon's key cache (the same persistProviderKeysToCache `nexus install` uses).
// Output is names only. A value is never printed, logged or accepted as an argument.

import type { Command } from 'commander';
import { spawn, type ChildProcess } from 'node:child_process';
import { userInfo } from 'node:os';

export const SHELL_ENV_MARKER = '__ELANOUS_SHELL_ENV__';

export interface ShellKeysDeps {
  /** The login shell's environment (default: `$SHELL -ilc` → `env -0`). */
  readShellEnv?: () => Promise<Record<string, string>>;
  /** This process's own environment (Windows: the desktop passes the person's Windows keys into WSL through WSLENV). */
  processEnv?: Readonly<Record<string, string | undefined>>;
  isImportable: (name: string) => boolean;
  listSecrets: () => Promise<string[]>;
  saveSecret: (id: string, value: string) => Promise<void>;
  /** Provider keys → the daemon's key cache (names written). */
  persistProviderKeys?: (env: Record<string, string>) => string[];
  initializeBackend: () => void;
  output: { log: (line: string) => void; error: (line: string) => void };
  setExitCode: (code: number) => void;
}

/** Parse `printf MARKER; env -0` output: anything an rc file printed before the marker is ignored. */
export function parseShellEnvDump(raw: string, marker = SHELL_ENV_MARKER): Record<string, string> {
  const at = raw.lastIndexOf(`${marker}\n`);
  if (at < 0) return {};
  const env: Record<string, string> = {};
  for (const entry of raw.slice(at + marker.length + 1).split('\0')) {
    const eq = entry.indexOf('=');
    if (eq <= 0) continue;
    const name = entry.slice(0, eq);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
    env[name] = entry.slice(eq + 1);
  }
  return env;
}

/** The person's login shell: $SHELL, else the account's shell, else /bin/zsh on macOS and /bin/bash elsewhere. */
export function loginShell(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.SHELL?.trim();
  if (fromEnv && fromEnv.startsWith('/')) return fromEnv;
  try {
    const shell = userInfo().shell;
    if (shell && shell.startsWith('/')) return shell;
  } catch { /* no passwd entry */ }
  return process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
}

/** Interactive login shell (keys usually live in ~/.zshrc / ~/.bashrc, which only interactive shells read); 15 s cap. */
export function defaultReadShellEnv(timeoutMs = 15_000): Promise<Record<string, string>> {
  return new Promise((resolve) => {
    let out = '';
    let child: ChildProcess;
    // Only identity + a minimal PATH: the rc files decide the rest (that is what is being read).
    const env: Record<string, string> = { HOME: process.env.HOME ?? '', USER: process.env.USER ?? '', LOGNAME: process.env.LOGNAME ?? '', TERM: 'dumb', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
    try {
      child = spawn(loginShell(), ['-ilc', `printf '%s\\n' '${SHELL_ENV_MARKER}'; env -0`], { stdio: ['ignore', 'pipe', 'ignore'], env: env as NodeJS.ProcessEnv });
    } catch { resolve({}); return; }
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout?.on('data', (d: Buffer) => { out += d.toString('utf8'); });
    child.once('error', () => { clearTimeout(timer); resolve({}); });
    child.once('close', () => { clearTimeout(timer); resolve(parseShellEnvDump(out)); });
  });
}

/** Catalogued names with a non-empty value in the shell and not already stored. Sorted, names only. */
export async function findShellKeys(deps: Pick<ShellKeysDeps, 'readShellEnv' | 'processEnv' | 'isImportable' | 'listSecrets'>): Promise<{ found: string[]; env: Record<string, string> }> {
  const shell = await (deps.readShellEnv ?? (() => defaultReadShellEnv()))();
  // Keys this process already has (Windows env via WSLENV) count too; the login shell's value wins when both exist.
  const own = Object.fromEntries(Object.entries(deps.processEnv ?? process.env)
    .filter((e): e is [string, string] => typeof e[1] === 'string' && deps.isImportable(e[0])));
  const env: Record<string, string> = { ...own, ...shell };
  const stored = new Set(await deps.listSecrets());
  const found = Object.keys(env)
    .filter((name) => deps.isImportable(name) && env[name]!.trim() !== '' && !env[name]!.includes('\0') && !stored.has(name))
    .sort();
  return { found, env };
}

export function registerSecretShellKeysCommand(secret: Command, deps: ShellKeysDeps): Command {
  return secret.command('shell-keys')
    .description('For the Elanous desktop app: list API keys set in your login shell (names only); --import saves the named ones.')
    .option('--import <names>', 'Comma-separated names from the list to save into the secret store')
    .allowExcessArguments(false)
    .action(async (opts: { import?: string }) => {
      try {
        deps.initializeBackend();
        const { found, env } = await findShellKeys(deps);
        if (opts.import === undefined) {
          deps.output.log(JSON.stringify({ found }));
          deps.setExitCode(0);
          return;
        }
        const wanted = [...new Set(opts.import.split(',').map((n) => n.trim()).filter(Boolean))];
        const unknown = wanted.filter((name) => !found.includes(name));
        if (!wanted.length || unknown.length) {
          deps.output.error(`secret shell-keys: not importable: ${unknown.join(', ') || '(none named)'}`);
          deps.setExitCode(2);
          return;
        }
        const imported: string[] = [];
        for (const name of wanted) {
          await deps.saveSecret(name, env[name]!.trim());
          imported.push(name);
        }
        const subset = Object.fromEntries(wanted.map((name) => [name, env[name]!.trim()]));
        const cached = deps.persistProviderKeys ? deps.persistProviderKeys(subset) : [];
        deps.output.log(JSON.stringify({ imported, keyCache: cached }));
        deps.setExitCode(0);
      } catch {
        deps.output.error('secret shell-keys failed');
        deps.setExitCode(1);
      }
    });
}
