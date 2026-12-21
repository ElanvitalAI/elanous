// kit/compute-grant — class code v1, the student's side: point Codex desktop at the class key (대표 12-08 17:3x · Windows 대표 12-08 23:5x).
// 🔗 내부 문서 `COMPUTE-GRANT` §9c
//
// After a redeem that carries a key, Elanous writes into <CODEX_HOME>/config.toml (Codex reads it; the person keeps signing in to
// ChatGPT with a free account):
//   · two lines at the top: `model_provider = "<class provider>"` ⊕ `model = "<class model>"` (earlier top-level `model_provider =` /
//     `model =` / `profile =` lines are commented, and restored on undo)
//   · one managed section at the end: the provider table (base_url · env_key · wire_api)
// Not a profile: Codex ≥ 0.17x refuses a top-level `profile =` («legacy `profile` config is no longer supported; use --profile
// with <name>.config.toml» — live on Windows 12-09) and the desktop app cannot pass `--profile`, so the class model is the default.
// The key itself never goes in config.toml: it goes in `<CODEX_HOME>/.env` (one managed block `<env_key>=…`). Every Codex binary —
// the CLI and the `app-server` the Codex desktop app starts — loads that file before anything else (openai/codex
// codex-rs/arg0 `load_dotenv()` · `find_codex_home()` = $CODEX_HOME or <home>/.codex), so the key reaches Codex however it was
// launched (Start menu, Explorer, a terminal) with no OS-wide variable and no command line carrying it (Terra #44227: argv is
// visible to other processes). Windows: the file is made owner-only (NTFS ACL: inheritance off · the person's SID full control)
// *before* the key is written into it — POSIX: 0600.
// Undo: when nothing was edited since the setup the original bytes come back exactly (the file was absent → absent again);
// otherwise only what the setup added is taken out.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { regenerateManagedBlock, removeManagedBlock } from '../../codex-config/managed-block.js';
import { ownerOnly } from './owner-only.js';
export { parseWhoamiSid, windowsOwnerOnlyArgs } from './owner-only.js';

export interface ClassLlmSetup { provider: string; apiBase: string; providerId: string; profile: string; envKey: string; model: string; wireApi: string; key: string; limit?: string; expiresAt?: string }
export interface CodexSetupDeps {
  home: string;
  platform: NodeJS.Platform;
  /** The environment Codex itself will see ($CODEX_HOME moves its home, like Codex's own lookup). Default: none. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Make a file readable by its owner only. Default: chmod 0600 (POSIX) · icacls with the person's SID (Windows). Throws on failure. */
  protect?: (path: string) => void;
}

/** Where the class setup writes on this device (~/.codex). */
export const localCodexDeps = (): CodexSetupDeps => ({ home: homedir(), platform: process.platform, env: process.env });

const START = '# managed by elanous — class code credit (`eln grant codex --undo` removes this section)';
const END = '# end elanous class code section';
const PROFILE_TAG = '# elanous class code';
const PREV_TAG = '# eln-class-prev # ';
const BOM = '\uFEFF';
const markers = { startMarker: START, endMarker: END };
const q = (s: string) => JSON.stringify(s); // TOML basic string (the values are policy identifiers / https URLs)
const sha = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');

/** <CODEX_HOME> the way Codex finds it: a non-empty $CODEX_HOME, else <home>/.codex. (Codex refuses to start when $CODEX_HOME is
 *  not an existing folder — so does the setup: see `codexHomeProblem`; never a quiet fallback to another folder.) */
export function codexHomeDir(home: string, env?: CodexSetupDeps['env']): string {
  const v = env?.CODEX_HOME;
  return v ? v : join(home, '.codex');
}
/** Why Codex would not start with this $CODEX_HOME (null = fine) — the setup stops with the same reason. */
export function codexHomeProblem(env?: CodexSetupDeps['env']): string | null {
  const v = env?.CODEX_HOME;
  if (!v) return null;
  try { return statSync(v).isDirectory() ? null : `CODEX_HOME points to ${v}, which is not a folder — Codex will not start either; fix CODEX_HOME and try again`; }
  catch { return `CODEX_HOME points to ${v}, which does not exist — Codex will not start either; fix CODEX_HOME and try again`; }
}
export const codexConfigPath = (home: string, env?: CodexSetupDeps['env']) => join(codexHomeDir(home, env), 'config.toml');
/** `<CODEX_HOME>/.env` — Codex loads it at start (values never pass through a command line). Only our managed lines change. */
export const codexEnvPath = (home: string, env?: CodexSetupDeps['env']) => join(codexHomeDir(home, env), '.env');
/** What the setup needs to put things back exactly (no secret: hashes and lengths only). */
export const codexClassStatePath = (home: string, env?: CodexSetupDeps['env']) => join(codexHomeDir(home, env), '.eln-class-state.json');

/** The config text with the class provider ⊕ profile in (idempotent: running it again replaces our section only). */
export function codexConfigWithClass(existing: string, s: Pick<ClassLlmSetup, 'providerId' | 'profile' | 'apiBase' | 'envKey' | 'wireApi' | 'model'>): string {
  const body = [
    `[model_providers.${s.providerId}]`, `name = ${q('Class credit (via Elanous)')}`, `base_url = ${q(s.apiBase)}`, `env_key = ${q(s.envKey)}`, `wire_api = ${q(s.wireApi)}`,
  ].join('\n');
  const cleared = codexConfigWithoutClass(existing);
  // a UTF-8 BOM (Notepad on Windows) stays the first bytes — a line put before it would make the file unreadable as TOML
  const bom = cleared.startsWith(BOM) ? BOM : '';
  // top-level keys live before the first table header — park the person's model / provider / (legacy) profile there, then ours first
  const lines = cleared.slice(bom.length).split('\n');
  const firstTable = lines.findIndex((l) => /^\s*\[/.test(l));
  const head = firstTable === -1 ? lines.length : firstTable;
  for (let i = 0; i < head; i++) if (/^\s*(model_provider|model|profile)\s*=/.test(lines[i]!)) lines[i] = `${PREV_TAG}${lines[i]}`;
  const ours = [`model_provider = ${q(s.providerId)} ${PROFILE_TAG}`, `model = ${q(s.model)} ${PROFILE_TAG}`];
  return regenerateManagedBlock(bom + [...ours, ...lines].join('\n'), body, markers).content;
}

/** The config text with everything the class setup added taken out (a parked `profile =` comes back). */
export function codexConfigWithoutClass(existing: string): string {
  const stripped = removeManagedBlock(existing, markers).content;
  const lines = stripped.split('\n').filter((l) => !l.endsWith(` ${PROFILE_TAG}`)).map((l) => (l.startsWith(PREV_TAG) ? l.slice(PREV_TAG.length) : l));
  return lines.join('\n');
}

const ENV_START = '# managed by elanous — class code key (`eln grant codex --undo` removes it)';
const ENV_END = '# end elanous class code key';
const envMarkers = { startMarker: ENV_START, endMarker: ENV_END };

/** Write-then-rename. `protect` runs on the still-empty temp file, so the text (maybe a key) never sits in a readable file; on
 *  NTFS a rename in the same folder keeps the temp file's ACL. Windows: an antivirus / indexer holding the target briefly → retry. */
function writeAtomic(path: string, text: string, protect?: (p: string) => void): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.eln-tmp`;
  writeFileSync(tmp, '', { mode: 0o600 });
  try {
    protect?.(tmp);
    writeFileSync(tmp, text, { mode: 0o600 });
    for (let i = 0; ; i++) {
      try { renameSync(tmp, path); break; } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code;
        if (i >= 20 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw e; // 출처: 내부 문서 `COMPUTE-GRANT` §9c — ~1 s
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
  } catch (e) { rmSync(tmp, { force: true }); throw e; }
}

interface ClassState { v: 1; /** the code (grant) whose benefit this setup is — only it may undo it */ owner?: string; config: { original: 'absent' | 'unknown' | string; written: string } | null; env: { original: 'absent' | 'unknown' | { len: number; sha: string }; written: string } | null }
function readClassState(path: string): ClassState | null {
  try { const s = JSON.parse(readFileSync(path, 'utf8')) as ClassState; return s?.v === 1 ? s : null; } catch { return null; }
}
const readOrNull = (path: string): string | null => {
  try { return readFileSync(path, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return null; throw e; }
};

/** Point Codex desktop at the class key. The person's config is kept next to it (`.eln-class-backup`) and put back on undo. */
export async function applyClassLlm(s: ClassLlmSetup, deps: CodexSetupDeps, owner?: string): Promise<{ ok: boolean; configPath: string; envSet: boolean; envPath: string; detail?: string }> {
  const path = codexConfigPath(deps.home, deps.env);
  const envPath = codexEnvPath(deps.home, deps.env);
  const statePath = codexClassStatePath(deps.home, deps.env);
  const protect = deps.protect ?? ownerOnly(deps.platform);
  const fail = (detail: string) => ({ ok: false, configPath: path, envSet: false, envPath, detail });
  const homeProblem = codexHomeProblem(deps.env);
  if (homeProblem) return fail(homeProblem);
  let existing: string | null;
  try { existing = readOrNull(path); } catch { return fail(`cannot read ${path}`); }
  const prior = readClassState(statePath);
  const backup = `${path}.eln-class-backup`;
  // the original = what is there before our first setup (a second redeem keeps the first original)
  const ours = existing !== null && existing.includes(START);
  // ours already there but no record of what was before (state file lost): «unknown» — undo then only takes our lines out,
  // never restores or deletes by a guess (train review: «absent» here made undo delete the person's config)
  let configOriginal: 'absent' | 'unknown' | string = prior?.config?.original ?? 'unknown';
  if (!ours) {
    configOriginal = existing === null ? 'absent' : sha(existing);
    if (existing !== null) copyFileSync(path, backup); else rmSync(backup, { force: true });
  }
  const nextConfig = codexConfigWithClass(existing ?? '', s);
  let envExisting: string | null;
  try { envExisting = readOrNull(envPath); } catch { return fail(`cannot read ${envPath}`); }
  const envOurs = envExisting !== null && envExisting.includes(ENV_START);
  const envOriginal: 'absent' | 'unknown' | { len: number; sha: string } =
    envOurs ? (prior?.env ? prior.env.original : 'unknown') : envExisting === null ? 'absent' : { len: envExisting.length, sha: sha(envExisting) };
  // the key block goes at the very end (after a newline we add only when the file lacks one) — undo cuts back to the original length
  const envBase = envOurs ? removeManagedBlock(envExisting!, envMarkers).content : (envExisting ?? '');
  // Codex sets every .env line in order (the last one wins): a line of the person's own with the same name would fight ours
  const nameRe = new RegExp(`^\\s*(?:export\\s+)?${s.envKey.replace(/[^A-Z0-9_]/gi, '')}\\s*=`, 'm');
  if (nameRe.test(envBase)) return fail(`${s.envKey} is already set in ${envPath} by another line — remove that line (or the other tool that wrote it) and try again`);
  const sep = envOurs || envBase === '' || envBase.endsWith('\n') ? '' : '\n';
  const nextEnv = envOurs ? regenerateManagedBlock(envExisting!, `${s.envKey}=${s.key}`, envMarkers).content : `${envBase}${sep}${ENV_START}\n${s.envKey}=${s.key}\n${ENV_END}\n`;
  try {
    // key first: a config that names a provider whose key is missing would break Codex; the reverse is harmless
    writeAtomic(envPath, nextEnv, protect);
  } catch (e) { return fail(`could not write ${s.envKey} to ${envPath}: ${String((e as Error)?.message ?? e).replaceAll(s.key, '[key]')}`); }
  try {
    writeAtomic(path, nextConfig);
    writeAtomic(statePath, `${JSON.stringify({ v: 1, ...(owner ? { owner } : {}), config: { original: configOriginal, written: sha(nextConfig) }, env: { original: envOriginal, written: sha(nextEnv) } } satisfies ClassState)}\n`);
  } catch (e) {
    // put back exactly what was there before this call (an earlier code's setup included) — not an undo by owner, which
    // would refuse while the state file still names the earlier code (Terra #44400 r2)
    const restore = (p: string, before: string | null, prot?: (q: string) => void) => { try { if (before === null) rmSync(p, { force: true }); else writeAtomic(p, before, prot); } catch { /* reported below */ } };
    restore(envPath, envExisting, protect);
    restore(path, existing);
    return fail(`could not write ${path}: ${String((e as Error)?.message ?? e)}`);
  }
  return { ok: true, configPath: path, envSet: true, envPath };
}

/** Undo: untouched since the setup → the original bytes (or no file) · edited since → our section and profile line out, a parked
 *  profile back, our key block out. */
export async function undoClassLlm(envKey: string, deps: CodexSetupDeps, owner?: string): Promise<{ configChanged: boolean; envCleared: boolean; notOwner?: boolean; code?: 'env-cleanup-failed' }> {
  void envKey; // the key block is found by its markers; the name stays in the signature for callers
  const path = codexConfigPath(deps.home, deps.env);
  const envPath = codexEnvPath(deps.home, deps.env);
  const statePath = codexClassStatePath(deps.home, deps.env);
  const state = readClassState(statePath);
  // another code's benefit holds the Codex setup now (a later code replaced this one): leave it alone
  if (owner && state?.owner && state.owner !== owner) return { configChanged: false, envCleared: true, notOwner: true };
  const backup = `${path}.eln-class-backup`;
  const restoredMark = `${statePath}.config-restored`;
  let configChanged = false;
  // A config restore already recorded (the previous undo put the bytes back, then the key cleanup failed): skip the
  // config step entirely. Running it again would delete a leftover class-tagged line that was in the original.
  // The mark is its own file: the state JSON stays byte-for-byte what the setup wrote (a marker-only failure must
  // not rewrite it), and it goes away with the state when the key cleanup finally succeeds.
  if (!existsSync(restoredMark)) {
    const cfg = readOrNull(path);
    let before = '';
    try { before = sha(readFileSync(path)); } catch { /* unreadable: do not record a restore — the retry still does this step */ }
    if (cfg !== null) {
      const exact = state?.config && sha(cfg) === state.config.written;
      if (exact && state!.config!.original === 'absent') { rmSync(path, { force: true }); configChanged = true; }
      else if (exact && existsSync(backup) && sha(readFileSync(backup, 'utf8')) === state!.config!.original) { writeAtomic(path, readFileSync(backup, 'utf8')); rmSync(backup, { force: true }); configChanged = true; }
      else { const next = codexConfigWithoutClass(cfg); if (next !== cfg) { writeAtomic(path, next); configChanged = true; } }
    }
    let after = '';
    try { after = sha(readFileSync(path)); } catch { /* gone or unreadable */ }
    if (before !== after) writeAtomic(restoredMark, `${after === '' ? 'absent' : after}\n`);
  }
  // Config first (a failure there leaves the key and the env untouched); then the key. If the key cannot be removed the
  // restore state stays — including that the config step already finished — so the next undo retries only the key.
  try { clearManagedEnv(envPath, state, deps); }
  catch { return { configChanged, envCleared: false, code: 'env-cleanup-failed' }; }
  rmSync(statePath, { force: true });
  rmSync(restoredMark, { force: true });
  return { configChanged, envCleared: true };
}

// Expiry leaves the provider and restore metadata for the undo — [Disconnect], or the desktop app-start restore (CLASS-EXPIRY-AUTO-RESTORE-CODEX).
// Require positive ownership here: a stale badge must never clear another setup.
export function clearEndedClassEnv(owner: string, deps: CodexSetupDeps = localCodexDeps()): void {
  const state = readClassState(codexClassStatePath(deps.home, deps.env));
  if (!owner || state?.owner !== owner || !state.env) return;
  clearManagedEnv(codexEnvPath(deps.home, deps.env), state, deps);
}

function clearManagedEnv(envPath: string, state: ClassState | null, deps: CodexSetupDeps): void {
  const env = readOrNull(envPath);
  if (env === null || !env.includes(ENV_START)) return;
  const o = state?.env && sha(env) === state.env.written ? state.env.original : null;
  if (o === 'absent') return rmSync(envPath, { force: true });
  const protect = deps.protect ?? ownerOnly(deps.platform);
  if (o && o !== 'unknown' && sha(env.slice(0, o.len)) === o.sha) return writeAtomic(envPath, env.slice(0, o.len), protect);
  // Edited file: splice whole marker lines without normalizing user whitespace or CRLF.
  const lines = env.split(/(?<=\n)/);
  const start = lines.findIndex(line => line.trimEnd() === ENV_START);
  const end = lines.findIndex((line, index) => index > start && line.trimEnd() === ENV_END);
  if (start < 0 || end < 0) throw new Error('Incomplete class key section');
  lines.splice(start, end - start + 1);
  const next = lines.join('');
  if (!next) rmSync(envPath, { force: true });
  else writeAtomic(envPath, next, protect);
}

// HTTP seat setup is independent of the class LLM and the shared local Studio server.
// The leading newline belongs to us. Remember absence separately from an empty file.
const meshEnv = 'ELANOUS_MESHY_SEAT';
const meshStart = '# managed by elanous — Meshy seat';
const meshEnd = '# end elanous Meshy seat';
function meshOriginal(text: string | null): string | null {
  if (text === null || !text.includes(meshStart)) return text;
  const start = text.indexOf('\n' + meshStart);
  const end = text.indexOf(meshEnd + '\n', start);
  if (start < 0 || end < start || text.lastIndexOf(meshStart) !== start + 1) throw new Error('Check the Meshy seat markers.');
  const rest = text.slice(0, start) + text.slice(end + meshEnd.length + 1);
  return !rest && text.startsWith('\n' + meshStart + ' (new file)\n') ? null : rest;
}

export function configureMeshySeat(deps: CodexSetupDeps, seat?: { relay: string; token: string }): boolean {
  const problem = codexHomeProblem(deps.env);
  if (problem) throw new Error(problem);
  const path = codexConfigPath(deps.home, deps.env);
  const envPath = codexEnvPath(deps.home, deps.env);
  const protect = deps.protect ?? ownerOnly(deps.platform);
  const config = readOrNull(path), env = readOrNull(envPath);
  let next = meshOriginal(config), nextEnv = meshOriginal(env);
  if (seat) {
    const url = new URL(seat.relay);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash ||
        !/^egs_[A-Za-z0-9_-]{20,80}$/.test(seat.token)) throw new Error('Invalid Meshy seat.');
    if (new RegExp('^\\s*(?:export\\s+)?' + meshEnv + '\\s*=', 'm').test(nextEnv ?? '') || deps.env?.[meshEnv])
      throw new Error(meshEnv + ' is already set.');
    const append = (base: string | null, body: string) =>
      (base ?? '') + '\n' + meshStart + (base === null ? ' (new file)' : '') + '\n' + body + '\n' + meshEnd + '\n';
    const endpoint = url.href.replace(/\/+$/, '') + '/mcp';
    const server = (text: string) => (Bun.TOML.parse(text.replace(/^\uFEFF/, '')) as {
      mcp_servers?: Record<string, { url?: string }>;
    }).mcp_servers?.['elanous-meshy'];
    if (server(next ?? '')) throw new Error('Meshy server already configured.');
    if (env !== nextEnv && server(config ?? '')?.url !== endpoint)
      throw new Error('Undo the previous Meshy seat before changing relays.');
    next = append(next, '[mcp_servers.elanous-meshy]\nurl = ' + q(endpoint) + '\nbearer_token_env_var = ' + q(meshEnv));
    if (server(next)?.url !== endpoint) throw new Error('Check the Meshy server entry.');
    nextEnv = append(nextEnv, meshEnv + '=' + seat.token);
  }
  const put = (p: string, text: string | null, acl?: (p: string) => void) =>
    text === null ? rmSync(p, { force: true }) : writeAtomic(p, text, acl);
  if (config === next && env === nextEnv) return false;
  if (config !== next) put(path, next);
  try { if (env !== nextEnv) put(envPath, nextEnv, protect); }
  catch (error) { if (config !== next) put(path, config); throw error; }
  return true;
}
