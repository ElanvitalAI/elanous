// kit/compute-grant — the class LLM into each student tool, through the relay (GRANT-CLASS-LLM-ALL-TOOLS · 대표 12-10). 🔗 COMPUTE-GRANT.md §9i
//
// One code, every tool. What a relay seat gives each tool (the credential is always the seat token — never a provider key):
//   codex          `<CODEX_HOME>/config.toml` ⊕ owner-only `.env` (codex-setup.ts · already done by redeem) — Responses surface
//   claude-code    `<CLAUDE_CONFIG_DIR|~/.claude>/settings.json` `env` (ANTHROPIC_BASE_URL ⊕ ANTHROPIC_AUTH_TOKEN ⊕ the class model)
//                  — Messages surface. Undo puts the original bytes back when nothing changed since, else takes our keys out.
//   claude-desktop third-party inference «Gateway» (Developer › Configure Third-Party Inference): base URL ⊕ static key (the
//                  token) ⊕ auth scheme bearer — shown to the person (or the onboarding wizard) to enter; its on-disk store is
//                  app-private and not written here until the Windows/macOS rehearsal proves the format.
//   antigravity    no relay surface yet: the app needs a personal Google account (not a Workspace domain account); its CLI
//                  takes a Gemini-compatible endpoint (GOOGLE_GEMINI_BASE_URL ⊕ GEMINI_API_KEY) — a Gemini surface is the next cell.
// Same file rule as Codex: a file that carries the token is made owner-only before the token is written (owner-only.ts).
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ownerOnly, type Protect } from './owner-only.js';

export interface ToolConnectDeps { home: string; platform: NodeJS.Platform; env?: Readonly<Record<string, string | undefined>>; protect?: Protect }
export interface RelayConnection { relay: string; token: string; claudeModel?: string | null; owner?: string }
export type ToolId = 'codex' | 'claude-code' | 'claude-desktop' | 'antigravity';
export interface ToolRow { tool: ToolId; how: 'written' | 'apply' | 'enter-in-app' | 'own-login'; detail: string; values?: Record<string, string> }

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const OUR_KEYS = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL'] as const;

export const claudeDir = (d: Pick<ToolConnectDeps, 'home' | 'env'>) => d.env?.CLAUDE_CONFIG_DIR || join(d.home, '.claude');
export const claudeSettingsPath = (d: Pick<ToolConnectDeps, 'home' | 'env'>) => join(claudeDir(d), 'settings.json');
const statePath = (d: Pick<ToolConnectDeps, 'home' | 'env'>) => join(claudeDir(d), '.eln-class-state.json');
const backupPath = (d: Pick<ToolConnectDeps, 'home' | 'env'>) => `${claudeSettingsPath(d)}.eln-class-backup`;
const anthropicBase = (relay: string) => `${relay.replace(/\/+$/, '')}/llm/anthropic`;

function readOrNull(path: string): string | null {
  try { return readFileSync(path, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return null; throw e; }
}
function writeAtomic(path: string, text: string, protect?: Protect): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.eln-tmp`;
  writeFileSync(tmp, '', { mode: 0o600 });
  try { protect?.(tmp); writeFileSync(tmp, text, { mode: 0o600 }); renameSync(tmp, path); } catch (e) { rmSync(tmp, { force: true }); throw e; }
}
// `ours` = sha of each env value we wrote (never the token itself): undo takes out a key only while it still holds our value
interface ClaudeState { v: 1; owner?: string; original: 'absent' | string; written: string; ours?: Record<string, string> }

/** Claude Code → the relay's Messages surface (settings.json `env`). The person's other settings stay as they are. */
export function applyClaudeCode(c: RelayConnection, deps: ToolConnectDeps): { ok: boolean; path: string; detail?: string } {
  const path = claudeSettingsPath(deps);
  const protect = deps.protect ?? ownerOnly(deps.platform);
  let existing: string | null;
  try { existing = readOrNull(path); } catch { return { ok: false, path, detail: `cannot read ${path}` }; }
  let json: Record<string, unknown> = {};
  if (existing !== null && existing.trim()) {
    try { const v = JSON.parse(existing) as unknown; if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object'); json = v as Record<string, unknown>; }
    catch { return { ok: false, path, detail: `${path} is not valid JSON — left untouched; fix it and try again` }; }
  }
  let prior: ClaudeState | null = null;
  try { prior = JSON.parse(readFileSync(statePath(deps), 'utf8')) as ClaudeState; } catch { prior = null; }
  // the original = before our first setup (a re-apply after a human edit keeps the first original and its backup)
  const original = prior && typeof prior.original === 'string' && prior.original.length > 0 ? prior.original : existing === null ? 'absent' : sha(existing);
  if (original !== 'absent' && original === (existing === null ? null : sha(existing))) copyFileSync(path, backupPath(deps));
  const env = { ...(json.env && typeof json.env === 'object' && !Array.isArray(json.env) ? json.env as Record<string, unknown> : {}) };
  env.ANTHROPIC_BASE_URL = anthropicBase(c.relay);
  env.ANTHROPIC_AUTH_TOKEN = c.token;
  if (c.claudeModel) { env.ANTHROPIC_MODEL = c.claudeModel; env.ANTHROPIC_DEFAULT_HAIKU_MODEL = c.claudeModel; }
  const next = `${JSON.stringify({ ...json, env }, null, 2)}\n`;
  const ours: Record<string, string> = { ...(prior && original === prior.original && prior.ours ? prior.ours : {}) };
  for (const k of OUR_KEYS) if (typeof env[k] === 'string' && (k === 'ANTHROPIC_BASE_URL' || k === 'ANTHROPIC_AUTH_TOKEN' || c.claudeModel)) ours[k] = sha(env[k] as string);
  try {
    writeAtomic(path, next, protect); // the token is in this file: owner-only before it is written
    writeAtomic(statePath(deps), `${JSON.stringify({ v: 1, ...(c.owner ? { owner: c.owner } : {}), original, written: sha(next), ours } satisfies ClaudeState)}\n`);
  } catch (e) {
    try { if (existing === null) rmSync(path, { force: true }); else writeAtomic(path, existing, protect); } catch { /* reported */ }
    return { ok: false, path, detail: `could not write ${path}: ${String((e as Error)?.message ?? e).replaceAll(c.token, '[token]')}` };
  }
  return { ok: true, path, ...(typeof env.ANTHROPIC_API_KEY === 'string' ? { detail: 'ANTHROPIC_API_KEY is also set in settings.json — Claude Code may prefer it; remove it for the class' } : {}) };
}

/** Undo: untouched since → the original bytes (or no file) · edited since, or the backup lost → only our env keys out (a key the
 *  person has since changed is theirs and stays; their own earlier value comes back only from an intact backup). No state file →
 *  this device has no class setup: nothing is touched. Another code's setup is left alone. `error` = our setup (and so the seat
 *  token) is still in the file — the state is kept so the undo can be run again. */
export function undoClaudeCode(deps: ToolConnectDeps, owner?: string): { changed: boolean; notOwner?: boolean; error?: string } {
  const path = claudeSettingsPath(deps);
  let state: ClaudeState | null = null;
  try { state = JSON.parse(readFileSync(statePath(deps), 'utf8')) as ClaudeState; } catch { state = null; }
  if (!state || typeof state.written !== 'string') return { changed: false }; // never set up here (or not by us) — touch nothing
  if (owner && state.owner && state.owner !== owner) return { changed: false, notOwner: true };
  const protect = deps.protect ?? ownerOnly(deps.platform);
  const done = (changed: boolean) => { rmSync(backupPath(deps), { force: true }); rmSync(statePath(deps), { force: true }); return { changed }; };
  let cur: string | null; let backup: string | null;
  try { cur = readOrNull(path); backup = readOrNull(backupPath(deps)); } catch { return { changed: false, error: `cannot read ${path}` }; }
  if (cur === null) return done(false);
  const intactBackup = backup !== null && sha(backup) === state.original ? backup : null;
  try {
    if (sha(cur) === state.written) {
      if (state.original === 'absent') { rmSync(path, { force: true }); return done(true); }
      if (intactBackup !== null) { writeAtomic(path, intactBackup, protect); return done(true); }
      // backup lost or not the original any more → fall through: take only our keys out
    }
    let json: Record<string, unknown>;
    try { json = JSON.parse(cur) as Record<string, unknown>; if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('not an object'); }
    catch { return { changed: false, error: `${path} is not valid JSON — the class settings (ANTHROPIC_*) are still in it; fix it and run again` }; }
    const env = { ...(json.env && typeof json.env === 'object' && !Array.isArray(json.env) ? json.env as Record<string, unknown> : {}) };
    let before: Record<string, unknown> = {};
    try { const b = intactBackup !== null ? (JSON.parse(intactBackup) as Record<string, unknown>).env : null; before = b && typeof b === 'object' ? b as Record<string, unknown> : {}; } catch { before = {}; }
    let touched = false;
    for (const k of OUR_KEYS) {
      if (!(k in env)) continue;
      // older state without `ours`: every one of our names counts as ours (what the first version did)
      const isOurs = state.ours ? typeof env[k] === 'string' && state.ours[k] === sha(env[k] as string) : true;
      if (!isOurs) continue;
      if (k in before) env[k] = before[k]; else delete env[k];
      touched = true;
    }
    if (!touched) return done(false);
    const next = { ...json, env };
    if (Object.keys(env).length === 0) delete (next as Record<string, unknown>).env;
    writeAtomic(path, `${JSON.stringify(next, null, 2)}\n`, protect);
    return done(true);
  } catch (e) {
    return { changed: false, error: `could not write ${path}: ${String((e as Error)?.message ?? e)}` };
  }
}

/** Every tool's row for one relay seat — what was written, what the person enters, what needs their own login. */
export function toolPlan(c: RelayConnection): ToolRow[] {
  return [
    { tool: 'codex', how: 'written', detail: 'Codex uses the class credit (Responses API through the relay) — restart Codex' },
    { tool: 'claude-code', how: 'apply', detail: 'Claude Code: `eln grant tools --apply claude-code` points it at the class credit (ANTHROPIC_BASE_URL → the relay)' },
    { tool: 'claude-desktop', how: 'enter-in-app', detail: 'Claude Desktop: Help › Troubleshooting › Enable Developer Mode → Developer › Configure Third-Party Inference → Gateway',
      values: { inferenceProvider: 'gateway', inferenceGatewayBaseUrl: anthropicBase(c.relay), inferenceGatewayApiKey: '<your class token — copy from Elanous>', inferenceGatewayAuthScheme: 'bearer' } },
    { tool: 'antigravity', how: 'own-login', detail: 'Antigravity: sign in with a personal Google account (school or company Google Workspace accounts are not included) — the class credit for it comes with the Gemini surface' },
  ];
}
