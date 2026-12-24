import { localMyInfoPresence } from '../nexus/config/secrets/file-backend.js';
import { MY_INFO_PREFIX, isMyInfoId, validProfile } from '../browser-shared/my-info-policy.js';
// BROWSER-SECRET-INJECT (0.4.5) · `elanous secret site <host> [--check]` — the desktop app's one door to a saved site sign-in.
// The Elanous desktop main process (Electron/Node — it cannot load the bun-only vault backend) runs this command with a pipe,
// gets {username?, password?} for site:<host>:username / site:<host>:password, and fills the page itself; agents never call it
// and never see its output. --check answers presence only (no value is read). Values go to a pipe only: a terminal is refused,
// like `secret env`. Ids come from graphs/policies/desktop-browser.yaml (credentials.id_prefix / *_suffix).

import type { Command } from 'commander';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { isatty } from 'node:tty';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import policyPack from '../../graphs/policies/desktop-browser.yaml';
import { getSecretAsync, listSecretIdsAsync, selectBackendFromConfig, importSecretBatchAsync } from '../nexus/config/secrets/index.js';

const SITE_HOST = /^[a-z0-9][a-z0-9.-]{0,252}$/;

export interface SecretSiteCliDeps {
  isStdoutTTY?: () => boolean;
  isStdinTTY?: () => boolean;
  readInput?: () => Promise<string>;
  inputLines?: () => AsyncIterable<string>;
  importSecrets?: typeof importSecretBatchAsync;
  fieldStore?: () => Promise<BrowserFieldStore>;
  recordUse?: (row: BrowserFieldUse) => void;
  initializeBackend?: () => void;
  getSecret?: (id: string) => Promise<string | undefined>;
  listSecrets?: () => Promise<string[]>;
  myInfoPresence?: (profile: string) => ReturnType<typeof localMyInfoPresence>;
  output?: { log: (line: string) => void; error: (line: string) => void };
  setExitCode?: (code: number) => void;
}

function siteIds(host: string): { username: string; password: string } {
  const c = (policyPack as { credentials?: { id_prefix?: unknown; username_suffix?: unknown; password_suffix?: unknown } }).credentials;
  if (typeof c?.id_prefix !== 'string' || typeof c.username_suffix !== 'string' || typeof c.password_suffix !== 'string') {
    throw new Error('desktop-browser policy: credentials.id_prefix / username_suffix / password_suffix missing');
  }
  return { username: `${c.id_prefix}${host}${c.username_suffix}`, password: `${c.id_prefix}${host}${c.password_suffix}` };
}

interface BrowserFieldStore {
  getSecretAsync(id: string): Promise<string | undefined>;
  setSecretAsync(id: string, value: string): Promise<unknown>;
}

interface BrowserFieldUse { service: string; name: string; operation: 'read' | 'save'; actor: 'secret browser-field' }

/** One line per call, written before the vault is touched. A line that cannot be written stops the call. Never a value. */
function recordFieldUse(row: BrowserFieldUse): void {
  const dir = join(getElanousConfigDir(), 'desktop');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  appendFileSync(join(dir, 'browser-vault.jsonl'), JSON.stringify({ ...row, time: new Date().toISOString() }) + '\n', { mode: 0o600 });
}

async function defaultBrowserFieldStore(): Promise<BrowserFieldStore> {
  const vault = await import('../nexus/config/secrets/index.js');
  if (process.platform === 'win32' && vault.selectBackendFromConfig() === 'file') {
    const { createNodeDpapi } = await import('../platform/dpapi-node.js');
    const { protectedSiteVault } = await import('../nexus/config/secrets/file-backend.js');
    const policy = (await import('../../graphs/policies/desktop-browser-policy.js')).default as { credentials: { cli_timeout_ms: number } };
    return protectedSiteVault(createNodeDpapi(Math.min(2 ** 31 - 1, Math.max(1, policy.credentials.cli_timeout_ms))));
  }
  return vault;
}

export async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > 64 * 1024) throw new Error('input too large');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function registerSecretSiteCommand(secret: Command, deps: SecretSiteCliDeps = {}): Command {
  const io = deps.output ?? console;
  const exit = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
  const stdoutTTY = deps.isStdoutTTY ?? (() => isatty(1));
  const init = deps.initializeBackend ?? (() => { selectBackendFromConfig(); });
  const get = deps.getSecret ?? getSecretAsync;
  const list = deps.listSecrets ?? listSecretIdsAsync;
  secret.command('browser-field <id>')
    .option('--save-stdin', 'Save the protected field from stdin')
    .option('--check', 'Report presence only')
    .allowExcessArguments(false)
    .action(async (id: string, opts: { saveStdin?: boolean; check?: boolean }) => {
      try {
        if (isMyInfoId(id)) {
          if (!opts.check || opts.saveStdin || !validProfile(id.slice(MY_INFO_PREFIX.length))) throw new Error('private field');
          io.log(JSON.stringify((deps.myInfoPresence ?? localMyInfoPresence)(id.slice(MY_INFO_PREFIX.length))));
          exit(0);
          return;
        }
        const match = /^site:([^:]+):([A-Za-z][\w.-]*)$/.exec(id);
        if (!match || !/^[a-z0-9][a-z0-9.-]{0,252}$/.test(match[1]!)) throw new Error('invalid field');
        if (opts.check) {
          if (opts.saveStdin) throw new Error('invalid input');
          init();
          io.log(JSON.stringify({ name: id, exists: (await list()).includes(id) }));
          exit(0);
          return;
        }
        if (opts.saveStdin && (deps.isStdinTTY ?? (() => isatty(0)))()) throw new Error('terminal');
        if (!opts.saveStdin && stdoutTTY()) throw new Error('terminal');
        let value: string | undefined;
        if (opts.saveStdin) {
          const input = await (deps.readInput ?? readStdin)();
          if (Buffer.byteLength(input) > 64 * 1024) throw new Error('input too large');
          const parsed: unknown = JSON.parse(input);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid input');
          const record = parsed as Record<string, unknown>;
          if (Object.keys(record).length !== 1 || typeof record.value !== 'string' || !record.value) throw new Error('invalid input');
          value = record.value;
        }
        (deps.recordUse ?? recordFieldUse)({ service: match[1]!, name: id, operation: opts.saveStdin ? 'save' : 'read', actor: 'secret browser-field' });
        init();
        const store = await (deps.fieldStore ?? defaultBrowserFieldStore)();
        if (value !== undefined) {
          await store.setSecretAsync(id, value);
          io.log('{"saved":true}');
        } else {
          io.log(JSON.stringify({ value: (await store.getSecretAsync(id)) ?? null }));
        }
        exit(0);
      } catch {
        io.error('secret browser-field failed');
        exit(1);
      }
    });

  const parseCredential = (text: string): { username?: string; password: string } => {
    if (Buffer.byteLength(text) > 64 * 1024) throw new Error('input too large');
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid input');
    const record = value as Record<string, unknown>;
    if (Object.keys(record).some(k => k !== 'username' && k !== 'password') || typeof record.password !== 'string' || !record.password || (record.username !== undefined && typeof record.username !== 'string')) throw new Error('invalid input');
    return record as { username?: string; password: string };
  };
  /** One question about one site, for the one-shot command and for the command that stays up. */
  const answerSite = async (host: string, ask: { check?: boolean; credential?: { username?: string; password: string } }): Promise<Record<string, unknown>> => {
    init();
    const ids = siteIds(host);
    if (ask.credential) {
      const { username, password } = ask.credential;
      const result = await (deps.importSecrets ?? importSecretBatchAsync)({ [ids.password]: password, ...(username !== undefined ? { [ids.username]: username } : {}) }, true);
      if (!result.imported) throw new Error('save failed');
      return { saved: true };
    }
    if (ask.check) {
      const present = new Set(await list());
      return { username: present.has(ids.username), password: present.has(ids.password) };
    }
    const [username, password] = await Promise.all([get(ids.username), get(ids.password)]);
    return { ...(username ? { username } : {}), ...(password ? { password } : {}) };
  };

  // The start of this command takes seconds on a slow PC, the vault itself milliseconds: the app starts it once and asks many times.
  secret.command('site-serve')
    .description('For the Elanous desktop app: answers saved site sign-in questions, one JSON line each, over its own pipe until the pipe closes.')
    .allowExcessArguments(false)
    .action(async () => {
      if (stdoutTTY() || (deps.isStdinTTY ?? (() => isatty(0)))()) { io.error('secret site-serve is read by the desktop app through a pipe'); exit(1); return; }
      for await (const line of (deps.inputLines ?? (() => createInterface({ input: process.stdin })))()) {
        let id: unknown;
        try {
          const ask = JSON.parse(line) as Record<string, unknown>;
          id = ask.id;
          const host = String(ask.host).toLowerCase();
          if (!Number.isInteger(id) || !SITE_HOST.test(host) || !['check', 'read', 'save'].includes(String(ask.op))) throw new Error('invalid input');
          const answer = await answerSite(host, ask.op === 'save' ? { credential: parseCredential(JSON.stringify(ask.credential)) } : { check: ask.op === 'check' });
          io.log(JSON.stringify({ id, answer }));
        } catch {
          io.log(JSON.stringify({ id: Number.isInteger(id) ? id : null, failed: true }));
        }
      }
      exit(0);
    });

  return secret.command('site <host>')
    .description('For the Elanous desktop app: a saved site sign-in (site:<host>:username/password) as JSON to a pipe; --check reports presence only.')
    .option('--check', 'Report which of username/password are saved, without reading values')
    .option('--save-stdin', 'Save a sign-in from a JSON object on stdin')
    .allowExcessArguments(false)
    .action(async (rawHost: string, opts: { check?: boolean; saveStdin?: boolean }) => {
      const host = rawHost.toLowerCase();
      if (!SITE_HOST.test(host)) { io.error('secret site: invalid host'); exit(2); return; }
      try {
        if (opts.saveStdin && (opts.check || (deps.isStdinTTY ?? (() => isatty(0)))())) throw new Error('invalid input');
        if (!opts.saveStdin && !opts.check && stdoutTTY()) { io.error('secret site refuses terminal output; it is read by the desktop app through a pipe'); exit(1); return; }
        const credential = opts.saveStdin ? parseCredential(await (deps.readInput ?? readStdin)()) : undefined;
        io.log(JSON.stringify(await answerSite(host, { check: opts.check, credential })));
        exit(0);
      } catch {
        io.error('secret site failed');
        exit(1);
      }
    });
}
