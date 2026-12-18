// kit/compute-grant — one local MCP server in Codex desktop's config.toml, shared by several apps (GRANT-MESHY-IN-CODEX ·
// ATELIER-MCP-SURFACE-MIN). 🔗 내부 문서 `COMPUTE-GRANT` §9j
//
// The Elanous desktop and the Atelier app both ship the same stdio MCP server (key from graphs/policies/atelier-product.yaml —
// the caller passes it, there is no default here). Codex must see it once: one managed section `[mcp_servers.<key>]` whose
// owners (the apps that registered it) are counted in `<CODEX_HOME>/.eln-mcp-<key>.json`. A second app adds itself as an
// owner without writing a second table · an owner leaving keeps the table while another owner remains · the last owner
// leaving puts the file back: untouched since the first registration → the original bytes (the file was absent → absent
// again) · edited since → only our section comes out. A table of the person's own with the same key is never overwritten.
// No secret is written: command · args (paths) · env names/flags only — a seat token stays in the device seats file.
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { regenerateManagedBlock, removeManagedBlock } from '../../codex-config/managed-block.js';
import { codexConfigPath, codexHomeDir, codexHomeProblem, type CodexSetupDeps } from './codex-setup.js';

export interface McpServerSpec {
  command: string;
  args: string[];
  /** fixed flags only (e.g. ELECTRON_RUN_AS_NODE = "1") — never a secret */
  env?: Record<string, string>;
  /** Codex waits this long for one tool call (3D generation takes minutes) */
  tool_timeout_sec?: number;
}
/** `written` = sha of the file as we last left it, or EDITED once the person changed it while we were registered (sticky): from
 *  then on the last owner leaving takes out only our section — never the original bytes back, never the file away. */
interface McpState { v: 1; key: string; owners: string[]; original: 'absent' | 'unknown' | { len: number; sha: string }; written: string }
const EDITED = 'edited-since-registered';

const KEY_RE = /^[a-z][a-z0-9_-]{0,47}$/;
const OWNER_RE = /^[a-z][a-z0-9-]{0,47}$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const q = (s: string) => JSON.stringify(s); // TOML basic string (paths and flags · Windows backslashes are escaped)
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const markersFor = (key: string) => ({
  startMarker: `# managed by elanous — MCP server «${key}» (owners: .eln-mcp-${key}.json · removed when the last owner disconnects)`,
  endMarker: `# end elanous MCP server «${key}»`,
});
export const codexMcpStatePath = (key: string, deps: CodexSetupDeps) => join(codexHomeDir(deps.home, deps.env), `.eln-mcp-${key}.json`);

function readOrNull(path: string): string | null {
  try { return readFileSync(path, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return null; throw e; }
}
function readState(path: string, key: string): McpState | null {
  try { const s = JSON.parse(readFileSync(path, 'utf8')) as McpState; return s?.v === 1 && s.key === key && Array.isArray(s.owners) ? s : null; } catch { return null; }
}
function writeAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.eln-tmp`;
  try { writeFileSync(tmp, text, { mode: 0o600 }); renameSync(tmp, path); } catch (e) { rmSync(tmp, { force: true }); throw e; }
}

/** The table body for one server (no markers). */
export function mcpServerTable(key: string, spec: McpServerSpec): string {
  const lines = [`[mcp_servers.${key}]`, `command = ${q(spec.command)}`, `args = [${spec.args.map(q).join(', ')}]`];
  if (spec.tool_timeout_sec && Number.isFinite(spec.tool_timeout_sec) && spec.tool_timeout_sec > 0) lines.push(`tool_timeout_sec = ${Math.round(spec.tool_timeout_sec)}`);
  const env = Object.entries(spec.env ?? {});
  if (env.length) lines.push(`env = { ${env.map(([k, v]) => `${k} = ${q(v)}`).join(', ')} }`);
  return lines.join('\n');
}

/** The text between our markers (no markers · no trailing newline). */
function managedBody(config: string, m: { startMarker: string; endMarker: string }): string {
  return config.slice(config.indexOf(m.startMarker) + m.startMarker.length, config.indexOf(m.endMarker)).replace(/^\n/, '').replace(/\n$/, '');
}

/** A `[mcp_servers.<key>]` (or a dotted `mcp_servers.<key>.…`) table that is not inside our managed section — the person's own. */
function personOwnsKey(config: string, key: string): boolean {
  const m = markersFor(key);
  const outside = removeManagedBlock(config, m).content;
  const esc = key.replace(/[-]/g, '\\-');
  return new RegExp(`^\\s*\\[\\s*mcp_servers\\.(?:"${esc}"|'${esc}'|${esc})\\s*[\\].]`, 'm').test(outside);
}

/** Register the server for `owner` (idempotent). */
export function applyCodexMcpServer(key: string, spec: McpServerSpec, deps: CodexSetupDeps, owner: string):
  { ok: true; changed: boolean; owners: string[] } | { ok: false; changed: false; owners: string[]; detail: string } {
  const no = (detail: string, owners: string[] = []) => ({ ok: false as const, changed: false as const, owners, detail });
  if (!KEY_RE.test(key)) return no(`not a server key: ${JSON.stringify(key)}`);
  if (!OWNER_RE.test(owner)) return no(`not an owner name: ${JSON.stringify(owner)}`);
  if (!spec.command || Object.keys(spec.env ?? {}).some((k) => !ENV_NAME_RE.test(k))) return no('the server needs a command, and env names must be plain names');
  const homeProblem = codexHomeProblem(deps.env);
  if (homeProblem) return no(homeProblem);
  const path = codexConfigPath(deps.home, deps.env);
  const statePath = codexMcpStatePath(key, deps);
  const m = markersFor(key);
  let config: string | null;
  try { config = readOrNull(path); } catch { return no(`cannot read ${path}`); }
  const state = readState(statePath, key);
  if (config !== null && personOwnsKey(config, key)) return no(`${path} already has its own [mcp_servers.${key}] — left as it is (remove it to let Elanous manage this server)`, state?.owners ?? []);
  const ours = config !== null && config.includes(m.startMarker);
  const owners = [...new Set([...(ours ? state?.owners ?? [] : []), owner])];
  // the command already registered keeps working unless its app is gone (then the newcomer's path takes over, once)
  const registeredCommand = ours ? /^command = (".*")$/m.exec(config!.slice(config!.indexOf(m.startMarker)))?.[1] : undefined;
  const keepRegistered = ours && registeredCommand && (() => { try { return existsSync(JSON.parse(registeredCommand) as string); } catch { return false; } })() && (state?.owners ?? []).some((o) => o !== owner);
  // the table another owner registered stays byte-for-byte (its command still exists) · otherwise this owner's spec is written
  const body = keepRegistered ? managedBody(config!, m) : mcpServerTable(key, spec);
  const base = config ?? '';
  const next = regenerateManagedBlock(base, body, m).content;
  const original: McpState['original'] = ours ? (state?.original ?? 'unknown') : config === null ? 'absent' : { len: base.length, sha: sha(base) };
  // a re-registration may only carry «untouched» forward when the file is still exactly as we left it (review r1 · #46493):
  // otherwise the person's own lines would count as ours and the last undo would put the original back over them
  const untouched = !ours || (!!state && state.written !== EDITED && sha(config!) === state.written);
  const written = untouched ? sha(next) : EDITED;
  const changed = next !== base;
  try {
    if (changed) writeAtomic(path, next);
    writeAtomic(statePath, `${JSON.stringify({ v: 1, key, owners, original, written } satisfies McpState)}\n`);
  } catch (e) {
    try { if (config === null) rmSync(path, { force: true }); else if (changed) writeAtomic(path, config); } catch { /* reported below */ }
    return no(`could not write ${path}: ${String((e as Error)?.message ?? e)}`, state?.owners ?? []);
  }
  return { ok: true, changed, owners };
}

/** Update only the `args` line of our managed `[mcp_servers.<key>]` table without altering `command`, `env`, or
 *  `tool_timeout_sec`, keeping `written` in sync so the last owner leaving still restores the exact original bytes. */
export function updateCodexMcpServerArgs(key: string, args: readonly string[], deps: CodexSetupDeps):
  { ok: true; changed: boolean } | { ok: false; changed: false; detail: string } {
  const no = (detail: string) => ({ ok: false as const, changed: false as const, detail });
  if (!KEY_RE.test(key)) return no(`not a server key: ${JSON.stringify(key)}`);
  if (!Array.isArray(args) || args.some((a) => typeof a !== 'string')) return no('server args must be strings');
  const homeProblem = codexHomeProblem(deps.env);
  if (homeProblem) return no(homeProblem);
  const path = codexConfigPath(deps.home, deps.env);
  const statePath = codexMcpStatePath(key, deps);
  const m = markersFor(key);
  let config: string | null;
  try { config = readOrNull(path); } catch { return no(`cannot read ${path}`); }
  const startIdx = config === null ? -1 : config.indexOf(m.startMarker);
  const endIdx = startIdx >= 0 ? config!.indexOf(m.endMarker, startIdx + m.startMarker.length) : -1;
  if (config === null || startIdx < 0 || endIdx < 0) return no(`${path} has no managed [mcp_servers.${key}] section`);
  const body = config.slice(startIdx + m.startMarker.length, endIdx).replace(/^\n/, '').replace(/\n$/, '');
  const argsLine = `args = [${args.map(q).join(', ')}]`;
  const nextBody = /^\s*args\s*=\s*.*$/m.test(body)
    ? body.replace(/^\s*args\s*=\s*.*$/m, () => argsLine)
    : /^\s*command\s*=\s*.*$/m.test(body)
      ? body.replace(/^\s*command\s*=\s*.*$/m, (line) => `${line}\n${argsLine}`)
      : `${body}\n${argsLine}`;
  const next = regenerateManagedBlock(config, nextBody, m).content;
  const state = readState(statePath, key);
  const untouched = !!state && state.written !== EDITED && sha(config) === state.written;
  const written = untouched ? sha(next) : EDITED;
  const changed = next !== config;
  try {
    if (changed) writeAtomic(path, next);
    if (state && (changed || written !== state.written)) {
      writeAtomic(statePath, `${JSON.stringify({ ...state, written } satisfies McpState)}\n`);
    }
  } catch (e) {
    try { if (changed) writeAtomic(path, config); } catch { /* reported below */ }
    return no(`could not write ${path}: ${String((e as Error)?.message ?? e)}`);
  }
  return { ok: true, changed };
}

/** Take `owner` off the server; the last owner removes the table (original bytes back when untouched since). */
export function undoCodexMcpServer(key: string, deps: CodexSetupDeps, owner: string): { restored: boolean; owners: string[] } {
  if (!KEY_RE.test(key)) return { restored: false, owners: [] };
  const path = codexConfigPath(deps.home, deps.env);
  const statePath = codexMcpStatePath(key, deps);
  const m = markersFor(key);
  const state = readState(statePath, key);
  const config = readOrNull(path);
  const ours = config !== null && config.includes(m.startMarker);
  if (!ours) { rmSync(statePath, { force: true }); return { restored: false, owners: [] }; }
  const owners = (state?.owners ?? [owner]).filter((o) => o !== owner);
  if (state && !state.owners.includes(owner)) return { restored: false, owners: state.owners };
  if (owners.length) {
    writeAtomic(statePath, `${JSON.stringify({ ...(state as McpState), owners } satisfies McpState)}\n`);
    return { restored: false, owners };
  }
  const exact = !!state && sha(config!) === state.written;
  const original = state?.original;
  if (exact && original === 'absent') rmSync(path, { force: true });
  else if (exact && original && typeof original === 'object' && sha(config!.slice(0, original.len)) === original.sha) writeAtomic(path, config!.slice(0, original.len));
  else writeAtomic(path, removeManagedBlock(config!, m).content);
  rmSync(statePath, { force: true });
  return { restored: true, owners: [] };
}

/** Locate the single-line PATH value inside a `[mcp_servers.<name>.env]` sub-table of our managed section
 *  (WIN-NODE-MCP-ENV-SUBTABLE). The sub-table runs until the next table header or the section end. Returns the value
 *  token offsets (a basic "…" or literal '…' string) or null for any other shape (multi-line string, dotted key, absent). */
function envSubtablePath(body: string, name: string): { valueStart: number; valueEnd: number } | null {
  const header = new RegExp(`^[ \\t]*\\[[ \\t]*mcp_servers[ \\t]*\\.[ \\t]*(?:${name}|"${name}"|'${name}')[ \\t]*\\.[ \\t]*(?:env|"env"|'env')[ \\t]*\\][ \\t]*(?:#.*)?$`, 'm');
  const found = header.exec(body);
  if (!found) return null;
  const tableStart = found.index + found[0].length;
  const rest = body.slice(tableStart);
  const nextHeader = /^[ \t]*\[/m.exec(rest);
  const table = nextHeader ? rest.slice(0, nextHeader.index) : rest;
  const pathLine = /^([ \t]*(?:PATH|"PATH"|'PATH')[ \t]*=[ \t]*)("(?:[^"\\\r\n]|\\.)*"(?!")|'[^'\r\n]*'(?!'))/m;
  const value = pathLine.exec(table);
  if (!value) return null;
  const valueStart = tableStart + value.index + value[1]!.length;
  return { valueStart, valueEnd: valueStart + value[2]!.length };
}

/** Only registered local servers with their matching markers belong to Elanous. */
export function codexMcpPaths(home: string, env: CodexSetupDeps['env'], repairPath?: (current: string) => string): { paths: string[]; userServers: number; changed: boolean; unsupportedEnv: string[] } {
  if (codexHomeProblem(env)) throw new Error('invalid Codex home');
  const path = codexConfigPath(home, env);
  const original = readOrNull(path);
  const paths: string[] = [];
  const unsupportedEnv: string[] = [];
  let userServers = 0;
  if (original === null) return { paths, userServers, unsupportedEnv, changed: false };
  const config = Bun.TOML.parse(original) as {
    mcp_servers?: Record<string, { command?: string; env?: Record<string, string> }>;
  };
  const states = new Map<string, McpState>();
  let updated = original;
  for (const [name, server] of Object.entries(config.mcp_servers ?? {})) {
    if (!server.command) continue;
    const statePath = codexMcpStatePath(name, { home, env, platform: 'win32' });
    const state = KEY_RE.test(name) && readState(statePath, name);
    const markers = markersFor(name);
    const start = updated.indexOf(markers.startMarker);
    const end = updated.indexOf(markers.endMarker, start);
    if (!state || !state.owners.length || start < 0 || end < 0 ||
        !updated.slice(start, end).split(/\r?\n/).includes(`[mcp_servers.${name}]`)) {
      userServers++;
      continue;
    }
    states.set(statePath, state);
    // Keep tracking the config hash, but never pin an inherited PATH.
    if (server.env?.PATH === undefined) continue;
    paths.push(server.env.PATH);
    const nextPath = repairPath?.(server.env.PATH);
    const body = updated.slice(start, end);
    const inlineEnv = /^env = \{.*\}$/m;
    const subtable = !inlineEnv.test(body) && envSubtablePath(body, name);
    if (!inlineEnv.test(body) && !subtable) {
      unsupportedEnv.push(name);
      continue;
    }
    if (nextPath === undefined || server.env.PATH === nextPath) continue;
    const vars = { ...server.env, PATH: nextPath };
    let next: string;
    if (subtable) {
      // `[mcp_servers.<name>.env]` hand-edited form: swap only the PATH value token · comments and other keys stay.
      next = body.slice(0, subtable.valueStart) + q(nextPath) + body.slice(subtable.valueEnd);
      const candidate = updated.slice(0, start) + next + updated.slice(end);
      let reparsed: string | undefined;
      try {
        reparsed = (Bun.TOML.parse(candidate) as typeof config).mcp_servers?.[name]?.env?.PATH;
      } catch { reparsed = undefined; }
      if (reparsed !== nextPath) {
        unsupportedEnv.push(name);
        continue;
      }
    } else {
      const line = 'env = { ' + Object.entries(vars).map(([k, v]) => `${k} = ${q(v)}`).join(', ') + ' }';
      next = body.replace(inlineEnv, () => line);
    }
    server.env = vars;
    updated = updated.slice(0, start) + next + updated.slice(end);
  }
  if (updated === original) return { paths, userServers, unsupportedEnv, changed: false };
  if (!isDeepStrictEqual(Bun.TOML.parse(updated), config) || readOrNull(path) !== original) {
    throw new Error('MCP profile changed or unsupported');
  }
  const before = sha(original);
  const after = sha(updated);
  const saved = new Map<string, McpState>();
  writeAtomic(path, updated);
  try {
    for (const [file, state] of states) {
      const written = state.written === before ? after : EDITED;
      if (written === state.written) continue;
      writeAtomic(file, JSON.stringify({ ...state, written }) + '\n');
      saved.set(file, state);
    }
  } catch (error) {
    writeAtomic(path, original);
    for (const [file, state] of saved) writeAtomic(file, JSON.stringify(state) + '\n');
    throw error;
  }
  return { paths: codexMcpPaths(home, env).paths, userServers, unsupportedEnv, changed: true };
}
