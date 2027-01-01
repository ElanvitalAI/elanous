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
import { closeSync, copyFileSync, existsSync, ftruncateSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { regenerateManagedBlock, removeManagedBlock } from '../../codex-config/managed-block.js';
import { ownerOnly, ownerOnlyAsync } from './owner-only.js';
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
export function codexConfigWithClass(
  existing: string,
  s: Pick<ClassLlmSetup, 'providerId' | 'profile' | 'apiBase' | 'envKey' | 'wireApi' | 'model'>,
  written?: { lines?: readonly string[]; section?: readonly string[] },
): string {
  const body = sectionLines(s).join('\n');
  const cleared = codexConfigWithoutClass(existing, written?.lines, written?.section);
  // a UTF-8 BOM (Notepad on Windows) stays the first bytes — a line put before it would make the file unreadable as TOML
  const bom = cleared.startsWith(BOM) ? BOM : '';
  // top-level keys live before the first table header — park the person's model / provider / (legacy) profile there, then ours first
  const lines = cleared.slice(bom.length).split('\n');
  const firstTable = lines.findIndex((l) => /^\s*\[/.test(l));
  const head = firstTable === -1 ? lines.length : firstTable;
  for (let i = 0; i < head; i++) if (/^\s*(model_provider|model|profile)\s*=/.test(lines[i]!)) lines[i] = `${PREV_TAG}${lines[i]}`;
  return regenerateManagedBlock(bom + [...classLines(s), ...lines].join('\n'), body, markers).content;
}

/** The two lines the setup puts at the top. The state file keeps them, so the undo can tell them from the person's own. */
const classLines = (s: Pick<ClassLlmSetup, 'providerId' | 'model'>) => [`model_provider = ${q(s.providerId)} ${PROFILE_TAG}`, `model = ${q(s.model)} ${PROFILE_TAG}`];
/** The exact section lines the setup writes. The state file keeps them so undo/re-setup preserves student edits inside the section. */
const sectionLines = (s: Pick<ClassLlmSetup, 'providerId' | 'apiBase' | 'envKey' | 'wireApi'>) => [
  `[model_providers.${s.providerId}]`, `name = ${q('Class credit (via Elanous)')}`, `base_url = ${q(s.apiBase)}`, `env_key = ${q(s.envKey)}`, `wire_api = ${q(s.wireApi)}`,
];
const hasLine = (text: string, marker: string) => text.split('\n').some((l) => l.trimEnd() === marker);
/** A line the setup writes inside its section (fallback when no recorded section lines are available). */
const OUR_SECTION_LINE = /^(?:\[model_providers\.[^\]]+\]|name = "Class credit \(via Elanous\)"|(?:base_url|env_key|wire_api) = ".*")$/;
/** Someone's own key inside our provider table: it cannot stay live once the table is gone, so it stays as a comment. */
const KEPT_TAG = '# kept from the class code section # ';

/** Take our section out. Lines someone wrote inside it stay, and a missing end marker never takes the lines after it. */
function withoutSection(text: string, section?: readonly string[]): string {
  const oursSet = section ? new Set(section) : null;
  const isOurs = (line: string) => (oursSet ? oursSet.has(line) : OUR_SECTION_LINE.test(line));
  while (hasLine(text, START)) {
    const lines = text.split('\n');
    const start = lines.findIndex((l) => l.trimEnd() === START);
    const stop = lines.findIndex((l, i) => i > start && (l.trimEnd() === END || l.trimEnd() === START));
    const closed = stop !== -1 && lines[stop]!.trimEnd() === END;
    const until = stop === -1 ? lines.length : stop;
    const body = lines.slice(start + 1, until);
    // our own section, untouched: the shared cutter also takes the blank line it added
    if (closed && body.every((l) => isOurs(l.trimEnd())) && text.indexOf(END) > text.indexOf(START)) {
      text = removeManagedBlock(text, markers).content;
      continue;
    }
    let inOurTable = true;
    const kept = body.flatMap((l) => {
      const ours = isOurs(l.trimEnd());
      if (/^\s*\[/.test(l)) inOurTable = ours;
      if (!inOurTable || !l.trim() || /^\s*#/.test(l)) return [l];
      return ours ? [] : [`${KEPT_TAG}${l}`];
    });
    lines.splice(start, until - start + (closed ? 1 : 0), ...kept);
    text = lines.join('\n');
  }
  while (hasLine(text, END)) {
    const lines = text.split('\n');
    const end = lines.findIndex((l) => l.trimEnd() === END);
    let start = -1;
    const tableHeader = section?.[0];
    for (let i = end - 1; i >= 0; i--) {
      const trimmed = lines[i]!.trimEnd();
      if (tableHeader ? trimmed === tableHeader : /^\s*\[model_providers\.[^\]]+\]\s*$/.test(trimmed) && isOurs(trimmed)) {
        start = i;
        break;
      }
    }
    if (start === -1) {
      start = end;
      for (let i = end - 1; i >= 0; i--) {
        const trimmed = lines[i]!.trimEnd();
        if (isOurs(trimmed)) start = i;
        else if (trimmed.trim() !== '') break;
      }
    }
    const body = lines.slice(start, end);
    let inOurTable = true;
    const kept = body.flatMap((l) => {
      const ours = isOurs(l.trimEnd());
      if (/^\s*\[/.test(l)) inOurTable = ours;
      if (!inOurTable || !l.trim() || /^\s*#/.test(l)) return [l];
      return ours ? [] : [`${KEPT_TAG}${l}`];
    });
    if (kept.length === 0) {
      const before = lines.slice(0, start).join('\n').replace(/\n+$/, '');
      const after = lines.slice(end + 1).join('\n').replace(/^\n+/, '');
      const sep = before.length > 0 && after.length > 0 ? '\n\n' : '';
      const trail = before.length > 0 || after.length > 0 ? '\n' : '';
      text = `${before}${sep}${after}`.replace(/\n+$/, '') + trail;
    } else {
      lines.splice(start, end - start + 1, ...kept);
      text = lines.join('\n');
    }
  }
  if (section && section.length > 0 && hasLine(text, section[0]!) && section.slice(1).some((l) => hasLine(text, l))) {
    const lines = text.split('\n');
    const start = lines.findIndex((l) => l.trimEnd() === section[0]!);
    const stop = lines.findIndex((l, i) => i > start && /^\s*\[/.test(l));
    const until = stop === -1 ? lines.length : stop;
    const body = lines.slice(start, until);
    let inOurTable = true;
    const kept = body.flatMap((l) => {
      const ours = isOurs(l.trimEnd());
      if (/^\s*\[/.test(l)) inOurTable = ours;
      if (!inOurTable || !l.trim() || /^\s*#/.test(l)) return [l];
      return ours ? [] : [`${KEPT_TAG}${l}`];
    });
    if (kept.length === 0) {
      const before = lines.slice(0, start).join('\n').replace(/\n+$/, '');
      const after = lines.slice(until).join('\n').replace(/^\n+/, '');
      const sep = before.length > 0 && after.length > 0 ? '\n\n' : '';
      const trail = before.length > 0 || after.length > 0 ? '\n' : '';
      text = `${before}${sep}${after}`.replace(/\n+$/, '') + trail;
    } else {
      lines.splice(start, until - start, ...kept);
      text = lines.join('\n');
    }
  }
  return text;
}

/**
 * The config text with everything the class setup added taken out (a parked `model =` / `profile =` comes back).
 * The tag alone does not make a line ours: a file can hold an older tagged line that the person kept. `written` = the lines the
 * setup recorded; without a record, the first live tagged line of each name above the first table, and only next to our own marks.
 */
export function codexConfigWithoutClass(existing: string, written?: readonly string[], section?: readonly string[]): string {
  const bom = existing.startsWith(BOM) ? BOM : '';
  const text = existing.slice(bom.length);
  const marked = hasLine(text, START) || hasLine(text, END) || text.split('\n').some((l) => l.startsWith(PREV_TAG));
  if (!marked && !written) return existing;
  const lines = withoutSection(text, section).split('\n');
  const table = lines.findIndex((l) => /^\s*\[/.test(l));
  for (const [i, name] of ['model_provider', 'model'].entries()) {
    const at = lines.findIndex((l, n) => (written ? l.trimEnd() === written[i]
      : (table === -1 || n < table) && l.startsWith(`${name} = `) && l.trimEnd().endsWith(` ${PROFILE_TAG}`)));
    if (at !== -1) lines[at] = '\0';
  }
  const rest = lines.filter((l) => l !== '\0');
  // A name the person set again after the setup wins. Their earlier line stays parked: the same key twice is not valid TOML.
  const head = rest.findIndex((l) => /^\s*\[/.test(l));
  const live = new Set(rest.slice(0, head === -1 ? rest.length : head).map((l) => /^\s*(model_provider|model|profile)\s*=/.exec(l)?.[1]));
  return bom + rest.map((l) => {
    const parked = l.startsWith(PREV_TAG) ? l.slice(PREV_TAG.length) : null;
    return parked === null || live.has(/^\s*(model_provider|model|profile)\s*=/.exec(parked)?.[1] ?? '') ? l : parked;
  }).join('\n');
}

const ENV_START = '# managed by elanous — class code key (`eln grant codex --undo` removes it)';
const ENV_END = '# end elanous class code key';

/** Write-then-rename. `protect` runs on the still-empty temp file, so the text (maybe a key) never sits in a readable file; on
 *  NTFS a rename in the same folder keeps the temp file's ACL. Windows: an antivirus / indexer holding the target briefly → retry. */
function writeAtomic(path: string, text: string, protect?: (p: string) => void): void {
  const tmp = emptyTemp(path);
  try {
    protect?.(tmp);
    fillAndSwap(tmp, path, text);
  } catch (e) { rmSync(tmp, { force: true }); throw e; }
}
/** The same for the calls that run in the desktop's own process: the wait for the Windows access tools leaves the window alive. */
async function writeKeyAtomic(path: string, text: string, protect: (p: string) => void | Promise<void>): Promise<void> {
  const tmp = emptyTemp(path, true);
  try {
    await protect(tmp);
    fillAndSwap(tmp, path, text);
  } catch (e) { rmSync(tmp, { force: true }); throw e; }
}
let temps = 0;
function emptyTemp(path: string, waits = false): string {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}${waits ? `.${++temps}` : ''}.eln-tmp`; // a file kept over a wait is never another writer's
  writeFileSync(tmp, '', { mode: 0o600 });
  return tmp;
}
function fillAndSwap(tmp: string, path: string, text: string): void {
  writeFileSync(tmp, text, { mode: 0o600 });
  for (let i = 0; ; i++) {
    try { renameSync(tmp, path); break; } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (i >= 20 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw e; // 출처: 내부 문서 `COMPUTE-GRANT` §9c — ~1 s
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

interface ClassState { v: 1; /** the code (grant) whose benefit this setup is — only it may undo it */ owner?: string; config: { original: 'absent' | 'unknown' | string; written: string; /** the two top lines we wrote */ lines?: string[]; /** the section lines we wrote */ section?: string[] } | null; env: { original: 'absent' | 'unknown' | { len: number; sha: string }; written: string; /** the key's name */ name?: string; lineHash?: string; blankHash?: string } | null }
function readClassState(path: string): ClassState | null {
  try { const s = JSON.parse(readFileSync(path, 'utf8')) as ClassState; return s?.v === 1 ? s : null; } catch { return null; }
}
const readOrNull = (path: string): string | null => {
  try { return readFileSync(path, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return null; throw e; }
};

/** Point Codex desktop at the class key. The person's config is kept next to it (`.eln-class-backup`) and put back on undo. */
export function applyClassLlm(s: ClassLlmSetup, deps: CodexSetupDeps, owner?: string): Promise<{ ok: boolean; configPath: string; envSet: boolean; envPath: string; detail?: string }> {
  return inTurn(codexConfigPath(deps.home, deps.env), () => applyInTurn(s, deps, owner));
}
/** One setup or undo of a Codex folder at a time in this process, in the order asked: a disconnect pressed during a setup runs after it. */
const turns = new Map<string, Promise<unknown>>();
function inTurn<T>(folder: string, body: () => Promise<T>): Promise<T> {
  const mine = (turns.get(folder) ?? Promise.resolve()).then(body, body);
  turns.set(folder, mine);
  const done = () => { if (turns.get(folder) === mine) turns.delete(folder); };
  mine.then(done, done);
  return mine;
}
async function applyInTurn(s: ClassLlmSetup, deps: CodexSetupDeps, owner?: string): ReturnType<typeof applyClassLlm> {
  const path = codexConfigPath(deps.home, deps.env);
  const envPath = codexEnvPath(deps.home, deps.env);
  const statePath = codexClassStatePath(deps.home, deps.env);
  const protect = deps.protect ?? ownerOnlyAsync(deps.platform);
  const fail = (detail: string) => ({ ok: false, configPath: path, envSet: false, envPath, detail });
  const homeProblem = codexHomeProblem(deps.env);
  if (homeProblem) return fail(homeProblem);
  // Wait for the access tools first, on an empty file: everything read below is then written without another wait in between.
  let ready: string;
  try { ready = emptyTemp(envPath, true); } catch (e) { return fail(`could not write ${envPath}: ${String((e as Error)?.message ?? e)}`); }
  try {
    await protect(ready);
    return await applyReady();
  } catch (e) { return fail(`could not write ${s.envKey} to ${envPath}: ${String((e as Error)?.message ?? e).replaceAll(s.key, '[key]')}`); }
  finally { rmSync(ready, { force: true }); }

  async function applyReady(): ReturnType<typeof applyClassLlm> {
  let existing: string | null;
  try { existing = readOrNull(path); } catch { return fail(`cannot read ${path}`); }
  const prior = readClassState(statePath);
  const backup = `${path}.eln-class-backup`;
  // the original = what is there before our first setup (a second redeem keeps the first original)
  const ours = existing !== null && hasLine(existing, START);
  // ours already there but no record of what was before (state file lost): «unknown» — undo then only takes our lines out,
  // never restores or deletes by a guess (train review: «absent» here made undo delete the person's config)
  // Edited since our last setup: the first original no longer holds everything the person wrote, so undo must not go back to it.
  let configOriginal: 'absent' | 'unknown' | string = prior?.config && existing !== null && sha(existing) === prior.config.written ? prior.config.original : 'unknown';
  if (!ours) {
    configOriginal = existing === null ? 'absent' : sha(existing);
    if (existing !== null) copyFileSync(path, backup); else rmSync(backup, { force: true });
  }
  const nextConfig = codexConfigWithClass(existing ?? '', s, prior?.config ?? undefined);
  let envExisting: string | null;
  try { envExisting = readOrNull(envPath); } catch { return fail(`cannot read ${envPath}`); }
  const envOurs = envExisting !== null && hasLine(envExisting, ENV_START);
  const envOriginal: 'absent' | 'unknown' | { len: number; sha: string } =
    envOurs ? (prior?.env && sha(envExisting!) === prior.env.written ? prior.env.original : 'unknown') : envExisting === null ? 'absent' : { len: envExisting.length, sha: sha(envExisting) };
  // the key block goes at the very end (after a newline we add only when the file lacks one) — undo cuts back to the original length
  let envBase = envExisting ?? '';
  try { if (envOurs) envBase = envWithoutClass(envBase, prior?.env ?? null); }
  catch { return fail(`the class key section in ${envPath} is damaged — remove the lines between and including its two markers and try again`); }
  // Codex sets every .env line in order (the last one wins): a line of the person's own with the same name would fight ours
  const nameRe = new RegExp(`^\\s*(?:export\\s+)?${s.envKey.replace(/[^A-Z0-9_]/gi, '')}\\s*=`, 'm');
  if (nameRe.test(envBase)) return fail(`${s.envKey} is already set in ${envPath} by another line — remove that line (or the other tool that wrote it) and try again`);
  const sep = envBase === '' || envBase.endsWith('\n') ? '' : '\n';
  const nextEnv = `${envBase}${sep}${ENV_START}\n${s.envKey}=${s.key}\n${ENV_END}\n`;
  try {
    // key first: a config that names a provider whose key is missing would break Codex; the reverse is harmless
    fillAndSwap(ready, envPath, nextEnv);
  } catch (e) { return fail(`could not write ${s.envKey} to ${envPath}: ${String((e as Error)?.message ?? e).replaceAll(s.key, '[key]')}`); }
  try {
    writeAtomic(path, nextConfig);
    writeAtomic(statePath, `${JSON.stringify({ v: 1, ...(owner ? { owner } : {}), config: { original: configOriginal, written: sha(nextConfig), lines: classLines(s), section: sectionLines(s) }, env: { original: envOriginal, written: sha(nextEnv), name: s.envKey, lineHash: sha(`${s.envKey}=${s.key}`), blankHash: sha(`${s.envKey}=${' '.repeat(Buffer.byteLength(s.key))}`) } } satisfies ClassState)}\n`);
  } catch (e) {
    // put back exactly what was there before this call (an earlier code's setup included) — not an undo by owner, which
    // would refuse while the state file still names the earlier code (Terra #44400 r2)
    const restore = async (p: string, before: string | null, prot: typeof protect = () => {}) => { try { if (before === null) rmSync(p, { force: true }); else await writeKeyAtomic(p, before, prot); } catch { /* reported below */ } };
    await restore(envPath, envExisting, protect);
    await restore(path, existing);
    return fail(`could not write ${path}: ${String((e as Error)?.message ?? e)}`);
  }
  // This setup starts a new undo. A record left by an earlier undo is also recognised as old there, so a failure here is harmless.
  try { rmSync(`${statePath}.config-restored`, { force: true }); } catch { /* see above */ }
  return { ok: true, configPath: path, envSet: true, envPath };
  }
}

/** Is this code's key in our section of `<CODEX_HOME>/.env`? False when a later code holds the Codex setup now. */
export function classKeyOnDevice(seat: { grant: string; llm?: { envKey: string } }, deps: CodexSetupDeps): boolean {
  const envKey = seat.llm?.envKey;
  const env = envKey ? readOrNull(codexEnvPath(deps.home, deps.env)) : null;
  if (!envKey || env === null) return false;
  const owner = readClassState(codexClassStatePath(deps.home, deps.env))?.owner;
  if (owner && owner !== seat.grant) return false;
  const lines = env.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trimEnd() === ENV_START), end = lines.findIndex((l, i) => i > start && l.trimEnd() === ENV_END);
  return start >= 0 && lines.slice(start + 1, end).some((l) => isKeyLine(l, envKey) && !!l.slice(l.indexOf('=') + 1).trim());
}

/** Undo: untouched since the setup → the original bytes (or no file) · edited since → our section and profile line out, a parked
 *  profile back, our key block out. */
export function undoClassLlm(envKey: string, deps: CodexSetupDeps, owner?: string): Promise<{ configChanged: boolean; envCleared: boolean; notOwner?: boolean; code?: 'env-cleanup-failed' | 'class-key-retained' }> {
  return inTurn(codexConfigPath(deps.home, deps.env), () => undoInTurn(envKey, deps, owner));
}
function hasManagedConfigLines(cfg: string, state: ClassState | null): boolean {
  const original = state?.config?.original;
  if (original && original !== 'absent' && original !== 'unknown' && sha(cfg) === original) return false;
  if (hasLine(cfg, START) || hasLine(cfg, END)) return true;
  if (state?.config?.lines?.some((l) => hasLine(cfg, l))) return true;
  if (state?.config?.section?.some((l) => hasLine(cfg, l))) return true;
  return false;
}

async function undoInTurn(envKey: string, deps: CodexSetupDeps, owner?: string): ReturnType<typeof undoClassLlm> {
  const path = codexConfigPath(deps.home, deps.env);
  const envPath = codexEnvPath(deps.home, deps.env);
  const statePath = codexClassStatePath(deps.home, deps.env);
  const state = readClassState(statePath);
  // another code's benefit holds the Codex setup now (a later code replaced this one): leave it alone
  if (owner && state?.owner && state.owner !== owner) return { configChanged: false, envCleared: true, notOwner: true };
  const backup = `${path}.eln-class-backup`;
  const restoredMark = `${statePath}.config-restored`;
  let configChanged = false;
  // The record says «the config step is done». It is written before the file changes: when it cannot be written nothing has changed
  // yet, and when the change fails the class settings are still there, which makes the record old (`live`) and the step runs again.
  // It is its own file so the state JSON stays byte for byte what the setup wrote.
  const cfg = readOrNull(path);
  const now = cfg === null ? 'absent' : sha(cfg);
  const live = cfg !== null && (now === state?.config?.written || hasManagedConfigLines(cfg, state));
  const restored = (() => {
    try { return readOrNull(restoredMark)?.trim() ?? null; }
    catch { return null; }
  })();
  if (live || restored !== now) {
    const original = state?.config?.original;
    let next: string | null = cfg;
    let fromBackup = false;
    if (cfg !== null && now !== original) {
      const exact = now === state?.config?.written;
      if (exact && original === 'absent') next = null;
      else if (exact && existsSync(backup) && sha(readFileSync(backup, 'utf8')) === original) { next = readFileSync(backup, 'utf8'); fromBackup = true; }
      else next = codexConfigWithoutClass(cfg, state?.config?.lines, state?.config?.section);
    }
    if (next !== cfg) {
      writeAtomic(restoredMark, `${next === null ? 'absent' : sha(next)}\n`);
      if (next === null) rmSync(path, { force: true }); else writeAtomic(path, next);
      if (fromBackup) rmSync(backup, { force: true });
      configChanged = true;
    }
  }
  // Config first (a failure there leaves the key and the env untouched); then the key. If the key cannot be removed the
  // restore state stays — including that the config step already finished — so the next undo retries only the key.
  try { clearManagedEnv(envPath, state, deps, envKey); }
  catch (e) {
    let retained = e instanceof RetainedClassKey;
    if (!retained) {
      try {
        const env = readOrNull(envPath);
        const name = state?.env?.name ?? envKey;
        retained = !!(env && name && env.split('\n').some(line => isKeyLine(line, name)) && managedEnvIndex(env, state?.env ?? null) < 0);
      } catch { /* An unreadable file does not prove a key is present. */ }
    }
    return { configChanged, envCleared: false, code: retained ? 'class-key-retained' : 'env-cleanup-failed' };
  }
  let afterCfg: string | null;
  try { afterCfg = readOrNull(path); }
  catch { return { configChanged, envCleared: true }; }
  if (afterCfg !== null && hasManagedConfigLines(afterCfg, state)) {
    return { configChanged, envCleared: true };
  }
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

/** First step of a disconnect: the class key itself is gone from .env before anything that can hang or fail. On Windows the full undo
 *  starts icacls to rewrite the file; the installed app once stopped there for good and left the key on the student's PC (12-22). */
export function eraseClassKey(deps: CodexSetupDeps, owner?: string, envKey?: string): void {
  const state = readClassState(codexClassStatePath(deps.home, deps.env));
  if (owner && state?.owner && state.owner !== owner) return;
  const envPath = codexEnvPath(deps.home, deps.env);
  const env = readOrNull(envPath);
  if (env !== null && hasLine(env, ENV_START)) {
    // Legacy records can prove the original block even after an append. Persist its line hashes
    // before blanking, so the subsequent undo can still recognize the blanked line after a cut.
    if (state?.env && !state.env.lineHash) {
      const index = managedEnvIndex(env, state.env);
      if (index >= 0) {
        const line = env.split(/(?<=\n)/)[index]!.replace(/\r?\n$/, '');
        const equals = line.indexOf('=');
        state.env.lineHash = sha(line);
        state.env.blankHash = sha(line.slice(0, equals + 1) + ' '.repeat(Buffer.byteLength(line.slice(equals + 1))));
        writeAtomic(codexClassStatePath(deps.home, deps.env), `${JSON.stringify(state)}\n`);
      }
    }
    eraseKeyValue(envPath, env, state?.env ?? null);
  }
}

/** Blank the value where it lies: same length, same file (its ACL stays), no temp file and no child process. */
type EnvRecord = NonNullable<ClassState['env']> | null;
/** Only a byte-identical recorded line is ours. Older state can prove an entirely untouched file. */
function managedEnvIndex(env: string, record: EnvRecord): number {
  const lines = env.split(/(?<=\n)/);
  const start = lines.findIndex((line) => line.trimEnd() === ENV_START);
  if (start < 0 || !record?.name) return -1;
  const index = start + 1;
  const line = lines[index];
  if (!line || !isKeyLine(line, record.name)) return -1;
  const hash = sha(line.replace(/\r?\n$/, ''));
  if (hash === record.lineHash || hash === record.blankHash || sha(env) === record.written) return index;
  // Legacy setup always appended its complete block at EOF. Verify that exact prefix, not
  // merely the markers or the key name, before treating an edited file as ours.
  if (!record.lineHash) {
    const end = lines.findIndex((line, i) => i > index && line.trimEnd() === ENV_END);
    if (end === index + 1 && sha(lines.slice(0, end + 1).join('')) === record.written) return index;
  }
  return -1;
}

function eraseKeyValue(envPath: string, env: string, record: EnvRecord): void {
  if (Buffer.byteLength(env) !== statSync(envPath).size) return;
  const lines = env.split(/(?<=\n)/);
  const index = managedEnvIndex(env, record);
  if (index < 0) return;
  const line = lines[index]!;
  const from = line.indexOf('=') + 1;
  const value = Buffer.byteLength(line.slice(from).replace(/\r?\n$/, ''));
  const at = Buffer.byteLength(lines.slice(0, index).join('') + line.slice(0, from));
  const file = openSync(envPath, 'r+');
  try { writeSync(file, Buffer.alloc(value, ' '), 0, value, at); } finally { closeSync(file); }
}

/** Is everything after `base` only what the setup added (its two markers around the one key line)? */
function onlyOurBlock(rest: string, name?: string): boolean {
  const lines = rest.replace(/^\r?\n/, '').split('\n');
  return !!name && lines.length === 4 && lines[0]!.trimEnd() === ENV_START && isKeyLine(lines[1]!, name) && lines[2]!.trimEnd() === ENV_END && lines[3] === '';
}

function clearManagedEnv(envPath: string, state: ClassState | null, deps: CodexSetupDeps, envKey = state?.env?.name): void {
  const env = readOrNull(envPath);
  if (env === null) return;
  if (!hasLine(env, ENV_START)) {
    // The start marker is gone but our key may not be: never report that as cleaned.
    if (hasLine(env, ENV_END) || (state?.env && envKey && env.split('\n').some((l) => isKeyLine(l, envKey)))) throw new Error('Incomplete class key section');
    return;
  }
  const name = state?.env?.name ?? envKey;
  const next = envWithoutClass(env, state?.env ?? null);
  eraseKeyValue(envPath, env, state?.env ?? null);
  // Nothing was written after our block → cut it off where it starts. No rewrite, so no icacls on Windows.
  const o = state?.env?.original;
  if (o === 'absent' && onlyOurBlock(env, name)) return rmSync(envPath, { force: true });
  if (o && o !== 'absent' && o !== 'unknown' && sha(env.slice(0, o.len)) === o.sha && onlyOurBlock(env.slice(o.len), name)
    && Buffer.byteLength(env) === statSync(envPath).size) {
    const file = openSync(envPath, 'r+');
    try { ftruncateSync(file, Buffer.byteLength(env.slice(0, o.len))); } finally { closeSync(file); }
    return;
  }
  if (!next) rmSync(envPath, { force: true });
  // Taking the key out must not depend on a Windows access tool: when one hung, the key stayed in the file (12-22). The text left has no
  // class key, and the file goes back to the access of its folder, as before the setup.
  else writeAtomic(envPath, next, deps.protect ?? (deps.platform === 'win32' ? undefined : ownerOnly(deps.platform)));
}

const isKeyLine = (line: string, name: string) => line.trimStart().replace(/^export\s+/, '').split('=')[0]!.trimEnd() === name && line.includes('=');
/** The .env text without our markers and key. Lines someone wrote between the markers stay, whitespace and CRLF as they were. */
class RetainedClassKey extends Error {}
function envWithoutClass(env: string, record: EnvRecord): string {
  const lines = env.split(/(?<=\n)/);
  const start = lines.findIndex((line) => line.trimEnd() === ENV_START);
  const end = lines.findIndex((line, index) => index > start && (line.trimEnd() === ENV_END || line.trimEnd() === ENV_START));
  if (start < 0 || end < 0 || lines[end]!.trimEnd() !== ENV_END) throw new Error('Incomplete class key section');
  const body = lines.slice(start + 1, end);
  if (managedEnvIndex(env, record) !== start + 1) {
    const keyName = record?.name;
    if (keyName && body.some((line) => isKeyLine(line, keyName))) throw new RetainedClassKey();
    throw new Error('Class key line changed or unrecorded');
  }
  const kept = body.slice(1);
  lines.splice(start, end - start + 1, ...kept);
  return lines.join('');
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
  const protect = deps.protect ?? (!seat && deps.platform === 'win32' ? undefined : ownerOnly(deps.platform)); // see clearManagedEnv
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
