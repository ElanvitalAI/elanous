import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';

export interface ProviderToolWiringDeps {
  home?: string;
  env?: Readonly<Record<string, string | undefined>>;
  root?: string;
}

export const CLAUDE_HELPER = 'eln ai key-helper ANTHROPIC_API_KEY';
export const CLAUDE_QUESTION = 'Claude Code is not signed in. Use this key in Claude Code too? Its settings file gets one line that asks Elanous for the key, and Anthropic bills every use to this key.';
type State = { status: 'on'; vaultId: string; existed: boolean; writtenHash: string } | { status: 'declined' };
const paths = (deps: ProviderToolWiringDeps) => {
  const home = deps.home ?? homedir();
  const env = deps.env ?? process.env;
  const root = deps.root ?? effectiveInstanceRoot();
  return { settings: join(env.CLAUDE_CONFIG_DIR?.trim() || join(home, '.claude'), 'settings.json'), state: join(root, 'ai-connect-claude.json'), backup: join(root, 'ai-connect-backups', 'claude-settings') };
};
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
function readState(path: string): State | null {
  try {
    const state = JSON.parse(readFileSync(path, 'utf8')) as State;
    if (state.status === 'declined' || (state.status === 'on' && typeof state.vaultId === 'string' && /^ANTHROPIC_API_KEY(?:_[2-9]\d*|_1\d+)?$/.test(state.vaultId) && typeof state.existed === 'boolean' && typeof state.writtenHash === 'string')) return state;
    throw new Error('Invalid tool state');
  } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw new Error('Could not read Claude Code tool state.'); }
}
function saveState(path: string, state: State): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
}
function settings(path: string): { text: string | null; value: Record<string, unknown> } {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { text: null, value: {} };
    throw e;
  }
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error('Claude Code settings are invalid; nothing changed.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Claude Code settings are not an object; nothing changed.');
  return { text, value: value as Record<string, unknown> };
}
function writeSettings(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const mode = existsSync(path) ? statSync(path).mode & 0o777 : 0o600;
  writeFileSync(path, text, { mode });
}
function removeFile(path: string): void {
  try { rmSync(lstatSync(path).isSymbolicLink() ? realpathSync(path) : path, { force: true }); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
}
export function claudeToolState(deps: ProviderToolWiringDeps = {}): 'off' | 'on' | 'own' | 'declined' | 'unknown' {
  const p = paths(deps);
  try {
    const state = readState(p.state);
    const value = settings(p.settings).value;
    const helper = value.apiKeyHelper;
    if (helper !== undefined && helper !== CLAUDE_HELPER) return 'own';
    if (helper === CLAUDE_HELPER) return state?.status === 'on' ? 'on' : 'unknown';
    const configuredEnv = value.env;
    if (configuredEnv && typeof configuredEnv === 'object' && !Array.isArray(configuredEnv) && ((configuredEnv as Record<string, unknown>).ANTHROPIC_API_KEY || (configuredEnv as Record<string, unknown>).ANTHROPIC_AUTH_TOKEN)) return 'own';
    if (state?.status === 'on') return 'unknown';
    return state?.status === 'declined' ? 'declined' : 'off';
  } catch { return 'unknown'; }
}
export function orphanedClaudeHelper(deps: ProviderToolWiringDeps = {}): boolean {
  const p = paths(deps);
  try { return settings(p.settings).value.apiKeyHelper === CLAUDE_HELPER && readState(p.state)?.status !== 'on'; } catch { return false; }
}
export function wiredClaudeVaultId(deps: ProviderToolWiringDeps = {}): string | null {
  const p = paths(deps);
  try { const state = readState(p.state); return state?.status === 'on' && settings(p.settings).value.apiKeyHelper === CLAUDE_HELPER ? state.vaultId : null; } catch { return null; }
}
export function declineClaudeTool(deps: ProviderToolWiringDeps = {}): void {
  const p = paths(deps);
  const state = readState(p.state);
  if (state?.status === 'on') throw new Error('Undo the existing connection first.');
  saveState(p.state, { status: 'declined' });
}
export function wireProviderTool(provider: string, vaultId: string, deps: ProviderToolWiringDeps = {}): string | null {
  if (provider !== 'claude') return null;
  if (!/^ANTHROPIC_API_KEY(?:_[2-9]\d*|_1\d+)?$/.test(vaultId)) throw new Error('Invalid Claude vault ID.');
  const p = paths(deps);
  const state = readState(p.state);
  const current = settings(p.settings);
  if (current.value.apiKeyHelper === CLAUDE_HELPER && state?.status !== 'on') throw new Error('Claude Code has an older Elanous connection without a record; undo it first.');
  if (claudeToolState(deps) === 'own') return 'Claude Code has its own credentials or apiKeyHelper — nothing changed.';
  if (current.value.apiKeyHelper !== undefined && current.value.apiKeyHelper !== CLAUDE_HELPER) return 'Claude Code has its own apiKeyHelper — nothing changed.';
  if (state?.status === 'on') {
    if (current.value.apiKeyHelper !== CLAUDE_HELPER) throw new Error('Claude Code settings changed; nothing changed.');
    saveState(p.state, { ...state, vaultId });
    return 'Claude Code now uses the newly saved key from the vault.';
  }
  if (existsSync(p.backup)) throw new Error('Claude Code backup already exists; nothing changed.');
  mkdirSync(dirname(p.backup), { recursive: true });
  writeFileSync(p.backup, current.text ?? '', { mode: 0o600, flag: 'wx' });
  const updated = `${JSON.stringify({ ...current.value, apiKeyHelper: CLAUDE_HELPER }, null, 2)}\n`;
  saveState(p.state, { status: 'on', vaultId, existed: current.text !== null, writtenHash: hash(updated) });
  writeSettings(p.settings, updated);
  return 'Claude Code is connected to the vault; Anthropic bills use to this key.';
}
function removeProperty(text: string, property: string): string {
  const members: Array<{ start: number; end: number; comma: number | null; key: string }> = [];
  let pos = text.indexOf('{') + 1;
  const whitespace = () => { while (/\s/.test(text[pos] ?? '') && pos < text.length) pos++; };
  while (pos < text.length) {
    whitespace();
    if (text[pos] === '}') break;
    const start = pos;
    if (text[pos] !== '"') throw new Error('Claude Code settings could not be edited.');
    pos++;
    while (pos < text.length) {
      if (text[pos] === '\\') { pos += 2; continue; }
      if (text[pos++] === '"') break;
    }
    const key = JSON.parse(text.slice(start, pos)) as string;
    whitespace();
    if (text[pos++] !== ':') throw new Error('Claude Code settings could not be edited.');
    let depth = 0; let quoted = false;
    for (; pos < text.length; pos++) {
      const ch = text[pos];
      if (quoted) {
        if (ch === '\\') { pos++; continue; }
        if (ch === '"') quoted = false;
      } else if (ch === '"') quoted = true;
      else if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') { if (depth === 0) break; depth--; }
      else if (ch === ',' && depth === 0) break;
    }
    let end = pos;
    while (end > start && /\s/.test(text[end - 1]!)) end--;
    const comma = text[pos] === ',' ? pos : null;
    members.push({ start, end, comma, key });
    if (comma === null) break;
    pos++;
  }
  const matches = members.filter((member) => member.key === property);
  if (matches.length !== 1) throw new Error('Claude Code helper is ambiguous; nothing changed.');
  const index = members.findIndex((member) => member.key === property);
  if (index < 0) throw new Error('Claude Code helper could not be found.');
  const member = members[index]!;
  const previous = members[index - 1];
  return previous?.comma !== null && previous?.comma !== undefined
    ? text.slice(0, previous.comma) + text.slice(member.end)
    : text.slice(0, member.start) + text.slice(member.comma === null ? member.end : member.comma + 1);
}
export function undoProviderTool(provider: string, deps: ProviderToolWiringDeps = {}): boolean {
  if (provider !== 'claude') return false;
  const p = paths(deps);
  const state = readState(p.state);
  const current = settings(p.settings);
  let changed = false;
  if (current.value.apiKeyHelper === CLAUDE_HELPER) {
    if (state?.status === 'on' && current.text !== null && hash(current.text) === state.writtenHash && (!state.existed || existsSync(p.backup))) {
      if (state.existed) writeSettings(p.settings, readFileSync(p.backup, 'utf8'));
      else removeFile(p.settings);
    } else {
      writeSettings(p.settings, removeProperty(current.text!, 'apiKeyHelper'));
    }
    changed = true;
  }
  if (state?.status === 'on' || changed) {
    rmSync(p.backup, { force: true });
    saveState(p.state, { status: 'declined' });
  }
  return changed;
}

function replaceLegacyModelProvider(text: string, value: unknown): string {
  const pattern = /"modelProvider"\s*:\s*"gemini"/g;
  const matches = [...text.matchAll(pattern)].filter((match) => {
    let depth = 0; let quoted = false;
    for (let i = 0; i < match.index!; i++) {
      const ch = text[i];
      if (quoted) { if (ch === '\\') i++; else if (ch === '"') quoted = false; }
      else if (ch === '"') quoted = true;
      else if (ch === '{' || ch === '[') depth++;
      else if (ch === '}' || ch === ']') depth--;
    }
    return depth === 1 && !quoted;
  });
  if (matches.length !== 1) throw new Error('Old Antigravity settings cannot be edited safely; nothing changed.');
  const match = matches[0]!;
  return text.slice(0, match.index!) + `"modelProvider": ${JSON.stringify(value)}` + text.slice(match.index! + match[0].length);
}
type LegacyFile = { path: string; backup: string; existed: boolean };
type LegacyRecord = { provider: string; files: LegacyFile[] };
function legacyLocation(deps: ProviderToolWiringDeps) {
  const home = deps.home ?? homedir();
  const env = deps.env ?? process.env;
  const root = env.ELANOUS_STATE_DIR?.trim() || home;
  return { home, env, root, file: join(root, 'ai-connect-tool-state.json') };
}
function legacyRecords(deps: ProviderToolWiringDeps): LegacyRecord[] {
  const p = legacyLocation(deps);
  try {
    const records: unknown = JSON.parse(readFileSync(p.file, 'utf8'));
    if (!Array.isArray(records) || !records.every((r) => r && typeof r.provider === 'string' && Array.isArray(r.files) && r.files.every((f: LegacyFile) => f && typeof f.path === 'string' && typeof f.backup === 'string' && typeof f.existed === 'boolean'))) throw new Error('Invalid state');
    return records as LegacyRecord[];
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new Error('Could not read the old tool connection state; nothing changed.');
  }
}
export function legacyToolProviders(deps: ProviderToolWiringDeps = {}): string[] {
  return legacyRecords(deps).map((r) => r.provider).filter((p) => ['claude', 'agy', 'grok'].includes(p));
}
export function undoLegacyTool(provider: string, deps: ProviderToolWiringDeps = {}, vaultValues: readonly string[] = []): boolean {
  const p = legacyLocation(deps);
  const records = legacyRecords(deps);
  const record = records.find((r) => r.provider === provider);
  if (!record) return false;
  const cacheDir = p.env.ELANOUS_KEY_CACHE_DIR?.trim() || join(p.home, '.cache');
  const loader = p.env.ELANOUS_KEY_LOADER?.trim() || join(p.home, '.config', 'api-key-setup', 'api-keys.zsh');
  const expected = provider === 'claude' ? [paths(deps).settings] : provider === 'agy'
    ? [join(p.home, '.gemini', 'antigravity-cli', 'settings.json'), join(cacheDir, 'gemini_api_key'), loader]
    : provider === 'grok' ? [join(cacheDir, 'xai_api_key'), loader] : [];
  const changes: Array<{ path: string; content: string | null }> = [];
  let carryCreatedLoader = false;
  for (const file of record.files) {
    if (!expected.includes(file.path) || dirname(file.backup) !== join(p.root, 'ai-connect-backups')) throw new Error('Old tool connection paths are not recognized; nothing changed.');
    let text: string;
    try { text = readFileSync(file.path, 'utf8'); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw new Error('An old tool file could not be read; nothing changed.');
    }
    const original = file.existed ? readFileSync(file.backup, 'utf8') : null;
    if (provider === 'claude') {
      const current = settings(file.path);
      if (current.value.apiKeyHelper !== CLAUDE_HELPER) continue;
      const before = original === null ? {} : JSON.parse(original);
      const written = `${JSON.stringify({ ...before, apiKeyHelper: CLAUDE_HELPER }, null, 2)}\n`;
      changes.push({ path: file.path, content: text === written ? original : removeProperty(text, 'apiKeyHelper') });
    } else if (file.path === loader) {
      const name = provider === 'agy' ? 'GEMINI_API_KEY' : 'XAI_API_KEY';
      const cacheName = provider === 'agy' ? 'gemini_api_key' : 'xai_api_key';
      const line = `_mk_key ${name} "${'${cache_dir:-$HOME/.cache}'}/${cacheName}"`;
      const start = text.indexOf(line);
      if (start < 0 || (start > 0 && text[start - 1] !== '\n') || !['\n', '\r', undefined].includes(text[start + line.length])) continue;
      let end = start + line.length;
      if (text[end] === '\r') end++;
      if (text[end] === '\n') end++;
      const updated = text.slice(0, start) + text.slice(end);
      const generated = 'cache_dir="${ELANOUS_KEY_CACHE_DIR:-$HOME/.cache}"\n_mk_key() { export "$1=$(cat "$2")"; }\n';
      carryCreatedLoader = !file.existed && updated !== generated;
      changes.push({ path: file.path, content: !file.existed && updated === generated ? null : updated });
    } else if (file.path.endsWith('settings.json')) {
      const current = settings(file.path);
      if (current.value.modelProvider !== 'gemini') continue;
      const before: Record<string, unknown> = original === null ? {} : JSON.parse(original);
      if (Object.hasOwn(before, 'modelProvider')) changes.push({ path: file.path, content: replaceLegacyModelProvider(text, before.modelProvider) });
      else changes.push({ path: file.path, content: removeProperty(text, 'modelProvider') });
    } else {
      if (!vaultValues.includes(text.trim())) throw new Error('The old cache file may have been edited; nothing changed.');
      changes.push({ path: file.path, content: original });
    }
  }
  const actualChanges = changes.filter((change) => change.content === null || readFileSync(change.path, 'utf8') !== change.content);
  for (const change of actualChanges) {
    if (change.content === null) removeFile(change.path);
    else writeSettings(change.path, change.content);
  }
  const remaining = records.filter((r) => r !== record);
  if (carryCreatedLoader) for (const other of remaining) for (const file of other.files) if (file.path === loader) file.existed = false;
  if (remaining.length) {
    writeFileSync(p.file, `${JSON.stringify(remaining)}\n`, { mode: 0o600 }); chmodSync(p.file, 0o600);
  } else rmSync(p.file, { force: true });
  for (const file of record.files) rmSync(file.backup, { force: true });
  return actualChanges.length > 0;
}

/** A connection a development build made keeps working until the person undoes it: its record is there and the settings line is still ours. */
export function legacyClaudeWired(deps: ProviderToolWiringDeps = {}): boolean {
  try { return legacyToolProviders(deps).includes('claude') && settings(paths(deps).settings).value.apiKeyHelper === CLAUDE_HELPER; } catch { return false; }
}

export function assertToolStatesReadable(deps: ProviderToolWiringDeps = {}): void {
  readState(paths(deps).state);
  legacyRecords(deps);
}

export const CODEX_QUESTION = 'Codex CLI is not signed in. Use this key in Codex CLI too? OpenAI bills use to this key.';
type CodexState = { status: 'declined' } | { status: 'on'; authHash: string };
function codexPaths(deps: ProviderToolWiringDeps) {
  const env = deps.env ?? process.env;
  return { auth: join(env.CODEX_HOME?.trim() || join(deps.home ?? homedir(), '.codex'), 'auth.json'), state: join(deps.root ?? effectiveInstanceRoot(), 'ai-connect-codex.json') };
}
function readCodexState(path: string): CodexState | null {
  try {
    const state = JSON.parse(readFileSync(path, 'utf8')) as CodexState;
    if (state.status === 'declined' || (state.status === 'on' && typeof state.authHash === 'string' && /^[a-f0-9]{64}$/.test(state.authHash))) return state;
    throw new Error('invalid');
  } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw new Error('Could not read Codex connection state.'); }
}
export function codexToolState(login: string, deps: ProviderToolWiringDeps = {}): string {
  try {
    const p = codexPaths(deps); const state = readCodexState(p.state);
    if (state?.status === 'on') {
      if (login !== 'api-key') return 'unknown';
      return hash(readFileSync(p.auth, 'utf8')) === state.authHash ? 'on' : 'unknown';
    }
    if (login !== 'out') return login === 'signed-in' || login === 'api-key' ? 'signed-in' : login;
    return state?.status === 'declined' ? 'declined' : 'off';
  } catch { return 'unknown'; }
}
export function codexAuthAbsent(deps: ProviderToolWiringDeps = {}): boolean {
  try { lstatSync(codexPaths(deps).auth); return false; }
  catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT'; }
}
export function declineCodexTool(deps: ProviderToolWiringDeps = {}): void {
  const p = codexPaths(deps); if (readCodexState(p.state)?.status === 'on') throw new Error('Undo the existing connection first.');
  saveState(p.state, { status: 'declined' });
}
const CODEX_LOCK_STALE_MS = 10 * 60_000; // not-policy: a safety bound far above the seconds one `codex login` or `codex logout` takes
/** Lock serializes changes by Elanous processes; the vendor auth file is always rechecked before an operation. */
export function withCodexLock<T>(deps: ProviderToolWiringDeps, work: () => T): T {
  const path = `${codexPaths(deps).state}.lock`;
  mkdirSync(dirname(path), { recursive: true });
  try { mkdirSync(path); } catch {
    // A program that was cut leaves its lock. The work inside takes seconds: an old lock belongs to nobody.
    let old = false;
    try { old = Date.now() - lstatSync(path).mtimeMs > CODEX_LOCK_STALE_MS; } catch { /* it has just gone */ }
    if (old) rmSync(path, { recursive: true, force: true });
    try { mkdirSync(path); } catch { throw new Error('Codex connection is busy; nothing changed. Try again in a moment.'); }
  }
  try { return work(); } finally { rmSync(path, { recursive: true, force: true }); }
}
export function recordCodexTool(key: string, deps: ProviderToolWiringDeps = {}): void {
  const p = codexPaths(deps); const text = readFileSync(p.auth, 'utf8');
  const parsed = JSON.parse(text) as { OPENAI_API_KEY?: unknown };
  if (parsed.OPENAI_API_KEY !== key) throw new Error('Codex authentication could not be verified.');
  mkdirSync(dirname(p.state), { recursive: true });
  writeFileSync(p.state, `${JSON.stringify({ status: 'on', authHash: hash(text) })}\n`, { mode: 0o600 }); chmodSync(p.state, 0o600);
}

/** Codex is still signed in by our own recorded connection, and with this very key. Reads only. */
export function codexConnectedWith(key: string, deps: ProviderToolWiringDeps = {}): boolean {
  try {
    const p = codexPaths(deps); const state = readCodexState(p.state); const text = readFileSync(p.auth, 'utf8');
    return state?.status === 'on' && hash(text) === state.authHash && (JSON.parse(text) as { OPENAI_API_KEY?: unknown }).OPENAI_API_KEY === key;
  } catch { return false; }
}

export function declineCodexToolAfterUndo(deps: ProviderToolWiringDeps = {}): void {
  const p = codexPaths(deps);
  if (readCodexState(p.state)?.status !== 'on') throw new Error('Codex connection record changed.');
  saveState(p.state, { status: 'declined' });
}
