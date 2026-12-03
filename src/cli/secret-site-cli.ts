// BROWSER-SECRET-INJECT (0.4.5) · `elanous secret site <host> [--check]` — the desktop app's one door to a saved site sign-in.
// The Elanous desktop main process (Electron/Node — it cannot load the bun-only vault backend) runs this command with a pipe,
// gets {username?, password?} for site:<host>:username / site:<host>:password, and fills the page itself; agents never call it
// and never see its output. --check answers presence only (no value is read). Values go to a pipe only: a terminal is refused,
// like `secret env`. Ids come from graphs/policies/desktop-browser.yaml (credentials.id_prefix / *_suffix).

import type { Command } from 'commander';
import { isatty } from 'node:tty';
import policyPack from '../../graphs/policies/desktop-browser.yaml';
import { getSecretAsync, listSecretIdsAsync, selectBackendFromConfig } from '../nexus/config/secrets/index.js';

export interface SecretSiteCliDeps {
  isStdoutTTY?: () => boolean;
  initializeBackend?: () => void;
  getSecret?: (id: string) => Promise<string | undefined>;
  listSecrets?: () => Promise<string[]>;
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

export function registerSecretSiteCommand(secret: Command, deps: SecretSiteCliDeps = {}): Command {
  const io = deps.output ?? console;
  const exit = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
  const stdoutTTY = deps.isStdoutTTY ?? (() => isatty(1));
  const init = deps.initializeBackend ?? (() => { selectBackendFromConfig(); });
  const get = deps.getSecret ?? getSecretAsync;
  const list = deps.listSecrets ?? listSecretIdsAsync;
  return secret.command('site <host>')
    .description('For the Elanous desktop app: a saved site sign-in (site:<host>:username/password) as JSON to a pipe; --check reports presence only.')
    .option('--check', 'Report which of username/password are saved, without reading values')
    .allowExcessArguments(false)
    .action(async (rawHost: string, opts: { check?: boolean }) => {
      const host = rawHost.toLowerCase();
      if (!/^[a-z0-9][a-z0-9.-]{0,252}$/.test(host)) { io.error('secret site: invalid host'); exit(2); return; }
      try {
        init();
        const ids = siteIds(host);
        if (opts.check) {
          const present = new Set(await list());
          io.log(JSON.stringify({ username: present.has(ids.username), password: present.has(ids.password) }));
          exit(0);
          return;
        }
        if (stdoutTTY()) { io.error('secret site refuses terminal output; it is read by the desktop app through a pipe'); exit(1); return; }
        const [username, password] = await Promise.all([get(ids.username), get(ids.password)]);
        io.log(JSON.stringify({ ...(username ? { username } : {}), ...(password ? { password } : {}) }));
        exit(0);
      } catch {
        io.error('secret site failed');
        exit(1);
      }
    });
}
