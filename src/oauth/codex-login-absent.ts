// The Codex program is not started for a worker when its home surely holds no login: it would only fail in a tab nobody looks at.
// «Surely»: a login by ChatGPT or by API key stands in auth.json, but Codex can also keep it in the system keyring, and a class
// code or a person's own provider needs no login at all. Whatever cannot be told from the two files lets Codex decide itself.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const filled = (value: unknown): boolean => typeof value === 'string' && value.length > 0;

/** null = the file is not there · undefined = it is there and cannot be read */
function read(path: string): string | null | undefined {
  try { return readFileSync(path, 'utf8'); } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined; }
}

/** The top lines of config.toml (before the first table) that move the login out of auth.json or make it unnecessary. */
function loginElsewhere(config: string): boolean {
  for (const line of config.split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) return false;
    const set = /^\s*(cli_auth_credentials_store|model_provider|profile)\s*=\s*["']([^"']*)["']/.exec(line);
    if (!set) continue;
    if (set[1] === 'cli_auth_credentials_store' ? set[2] !== 'file' : set[1] === 'profile' || set[2] !== 'openai') return true;
  }
  return false;
}

export function codexLoginSurelyAbsent(home: string): boolean {
  const auth = read(join(home, 'auth.json'));
  if (auth === undefined) return false;
  if (auth !== null) {
    try {
      const saved = JSON.parse(auth) as { auth_mode?: unknown; OPENAI_API_KEY?: unknown; tokens?: { access_token?: unknown; refresh_token?: unknown } | null } | null;
      if (filled(saved?.OPENAI_API_KEY) || filled(saved?.tokens?.access_token) || filled(saved?.tokens?.refresh_token)) return false;
      if (filled(saved?.auth_mode) && saved?.auth_mode !== 'chatgpt' && saved?.auth_mode !== 'apikey') return false; // a way to sign in this file does not know
    } catch { /* not a login file */ }
  }
  const config = read(join(home, 'config.toml'));
  return config === null || (config !== undefined && !loginElsewhere(config));
}
