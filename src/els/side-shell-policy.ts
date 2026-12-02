// ELS-SIDE-SHELL-PTY-LOOP — the side shell's run rules (graphs/policies/els-side-shell.yaml). A malformed pack throws,
// naming the field — no silent default (the side-shell op answers that error and runs nothing).
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

/** `readHostsExempt`: the rule does not hold a curl whose every target host is in `readPostHosts` (PR2). */
export interface SideShellAskRule { readonly reason: string; readonly re: RegExp; readonly readHostsExempt?: boolean }

/** PR2 · tool acquisition: one installer row (`line` has `{package}`); `anyTool` = it may install a tool the table does not name. */
export interface SideShellInstaller { readonly name: string; readonly check: string; readonly line: string; readonly anyTool: boolean }

/** PR2 · the mission workbench's numbers (graphs/policies/els-side-shell.yaml `mission` · `need` · `script` · `secret` · `record`). */
export interface SideMissionPolicy {
  readonly goalMaxChars: number;
  readonly stepsMax: number;
  readonly stepMaxChars: number;
  readonly noteMaxChars: number;
  readonly summaryMaxBytes: number;
  readonly budget: { readonly commands: number; readonly minutes: number; readonly networkCommands: number };
  readonly network: RegExp;
}
export interface SideNeedPolicy {
  readonly checkTimeoutMs: number;
  readonly installers: readonly SideShellInstaller[];
  /** command → package: a plain name (every any_tool installer) or installer → package (exactly those installers). */
  readonly tools: Readonly<Record<string, string | Readonly<Record<string, string>>>>;
}

export interface SideShellPolicy {
  /** Output quiet this long (and the shell back in the foreground) = the command ended. */
  readonly idleMs: number;
  /** The foreground probe counts only when it was taken at least this long after the line was typed. */
  readonly settleMs: number;
  /** One wait answers within this. */
  readonly waitMaxMs: number;
  /** A new side shell's prompt: the first line waits for its output to go quiet, at most this long. */
  readonly startWaitMs: number;
  readonly outputMaxBytes: number;
  readonly readMaxLines: number;
  readonly cardTtlMs: number;
  /** Side shells one els server keeps at most (one per eln tab ⊕ the shared one). */
  readonly maxShells: number;
  /** A side shell idle (no output, shell in the foreground) this long is closed. */
  readonly idleCloseMinutes: number;
  /** Lines held for an approval card beyond the door's danger table. */
  readonly ask: readonly SideShellAskRule[];
  /** PR2: a curl POST to one of these hosts is a read (no card). */
  readonly readPostHosts: readonly string[];
  readonly mission: SideMissionPolicy;
  readonly need: SideNeedPolicy;
  readonly script: { readonly maxBytes: number; readonly descriptionMaxChars: number };
  readonly secret: { readonly minChars: number };
  readonly record: { readonly mp4Fps: number; readonly mp4MaxFrames: number; readonly renderWaitMs: number };
}

export const sideShellPolicyPath = (root = resolve(import.meta.dir, '../..')): string => join(root, 'graphs', 'policies', 'els-side-shell.yaml');

function positiveInt(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new Error(`els-side-shell policy: ${field} must be a positive integer`);
  return value;
}

const section = (value: unknown, field: string): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`els-side-shell policy: ${field} must be a map`);
  return value as Record<string, unknown>;
};
const textField = (value: unknown, field: string): string => {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`els-side-shell policy: ${field} must be text`);
  return value.trim();
};
const regex = (value: unknown, field: string): RegExp => {
  try { return new RegExp(textField(value, field)); } catch (error) { if (error instanceof SyntaxError) throw new Error(`els-side-shell policy: ${field} is not a regular expression`); throw error; }
};
const PLAIN = /^[A-Za-z0-9._+@/-]{1,128}$/;

function parseNeed(raw: unknown): SideNeedPolicy {
  const body = section(raw, 'need');
  if (!Array.isArray(body.installers) || !body.installers.length) throw new Error('els-side-shell policy: need.installers must be a list');
  const installers = body.installers.map((row, index): SideShellInstaller => {
    const one = section(row, `need.installers[${index}]`);
    const line = textField(one.line, `need.installers[${index}].line`);
    if (!line.includes('{package}')) throw new Error(`els-side-shell policy: need.installers[${index}].line must name {package}`);
    const check = textField(one.check, `need.installers[${index}].check`);
    if (!PLAIN.test(check)) throw new Error(`els-side-shell policy: need.installers[${index}].check must be a command name`);
    return { name: textField(one.name, `need.installers[${index}].name`), check, line, anyTool: one.any_tool === true };
  });
  const tools: Record<string, string | Record<string, string>> = {};
  for (const [tool, value] of Object.entries(section(body.tools ?? {}, 'need.tools'))) {
    if (typeof value === 'string' && PLAIN.test(value)) { tools[tool] = value; continue; }
    const map = section(value, `need.tools.${tool}`);
    const out: Record<string, string> = {};
    for (const [installer, pkg] of Object.entries(map)) {
      if (typeof pkg !== 'string' || !PLAIN.test(pkg)) throw new Error(`els-side-shell policy: need.tools.${tool}.${installer} must be a package name`);
      out[installer] = pkg;
    }
    tools[tool] = out;
  }
  return { checkTimeoutMs: positiveInt(body.check_timeout_ms, 'need.check_timeout_ms'), installers, tools };
}

export function parseSideShellPolicy(text: string): SideShellPolicy {
  const raw = parse(text) as { version?: unknown; side_shell?: Record<string, unknown>; ask?: unknown; read_post_hosts?: unknown; mission?: unknown; need?: unknown; script?: unknown; secret?: unknown; record?: unknown } | null;
  if (!raw || typeof raw !== 'object' || raw.version !== 1) throw new Error('els-side-shell policy: version must be 1');
  const body = raw.side_shell ?? {};
  if (!Array.isArray(raw.ask)) throw new Error('els-side-shell policy: ask must be a list');
  const ask = raw.ask.map((row, index): SideShellAskRule => {
    const rule = row as { reason?: unknown; pattern?: unknown; except_read_post_hosts?: unknown } | null;
    if (!rule || typeof rule.reason !== 'string' || !rule.reason.trim()) throw new Error(`els-side-shell policy: ask[${index}].reason must be text`);
    if (typeof rule.pattern !== 'string' || !rule.pattern) throw new Error(`els-side-shell policy: ask[${index}].pattern must be text`);
    try { return { reason: rule.reason.trim(), re: new RegExp(rule.pattern), ...(rule.except_read_post_hosts === true ? { readHostsExempt: true } : {}) }; }
    catch { throw new Error(`els-side-shell policy: ask[${index}].pattern is not a regular expression`); }
  });
  return {
    idleMs: positiveInt(body.idle_ms, 'side_shell.idle_ms'),
    settleMs: positiveInt(body.settle_ms, 'side_shell.settle_ms'),
    waitMaxMs: positiveInt(body.wait_max_ms, 'side_shell.wait_max_ms'),
    startWaitMs: positiveInt(body.start_wait_ms, 'side_shell.start_wait_ms'),
    outputMaxBytes: positiveInt(body.output_max_bytes, 'side_shell.output_max_bytes'),
    readMaxLines: positiveInt(body.read_max_lines, 'side_shell.read_max_lines'),
    cardTtlMs: positiveInt(body.card_ttl_ms, 'side_shell.card_ttl_ms'),
    maxShells: positiveInt(body.max_shells, 'side_shell.max_shells'),
    idleCloseMinutes: positiveInt(body.idle_close_minutes, 'side_shell.idle_close_minutes'),
    ask,
    ...parsePr2(raw),
  };
}

/** PR2 sections (after the PR1 fields, so a PR1 error still names its own field first). */
function parsePr2(raw: { read_post_hosts?: unknown; mission?: unknown; need?: unknown; script?: unknown; secret?: unknown; record?: unknown }): Pick<SideShellPolicy, 'readPostHosts' | 'mission' | 'need' | 'script' | 'secret' | 'record'> {
  if (!Array.isArray(raw.read_post_hosts) || raw.read_post_hosts.some((host) => typeof host !== 'string' || !/^[a-z0-9.-]+$/.test(host))) throw new Error('els-side-shell policy: read_post_hosts must be a list of host names');
  const mission = section(raw.mission, 'mission');
  const budget = section(mission.budget, 'mission.budget');
  const script = section(raw.script, 'script');
  const secret = section(raw.secret, 'secret');
  const record = section(raw.record, 'record');
  return {
    readPostHosts: raw.read_post_hosts as string[],
    mission: {
      goalMaxChars: positiveInt(mission.goal_max_chars, 'mission.goal_max_chars'),
      stepsMax: positiveInt(mission.steps_max, 'mission.steps_max'),
      stepMaxChars: positiveInt(mission.step_max_chars, 'mission.step_max_chars'),
      noteMaxChars: positiveInt(mission.note_max_chars, 'mission.note_max_chars'),
      summaryMaxBytes: positiveInt(mission.summary_max_bytes, 'mission.summary_max_bytes'),
      budget: { commands: positiveInt(budget.commands, 'mission.budget.commands'), minutes: positiveInt(budget.minutes, 'mission.budget.minutes'), networkCommands: positiveInt(budget.network_commands, 'mission.budget.network_commands') },
      network: regex(mission.network_pattern, 'mission.network_pattern'),
    },
    need: parseNeed(raw.need),
    script: { maxBytes: positiveInt(script.max_bytes, 'script.max_bytes'), descriptionMaxChars: positiveInt(script.description_max_chars, 'script.description_max_chars') },
    secret: { minChars: positiveInt(secret.min_chars, 'secret.min_chars') },
    record: { mp4Fps: positiveInt(record.mp4_fps, 'record.mp4_fps'), mp4MaxFrames: positiveInt(record.mp4_max_frames, 'record.mp4_max_frames'), renderWaitMs: positiveInt(record.render_wait_ms, 'record.render_wait_ms') },
  };
}

let cached: SideShellPolicy | undefined;
export function loadSideShellPolicy(path?: string): SideShellPolicy {
  if (!path && cached) return cached;
  const file = path ?? sideShellPolicyPath();
  if (!existsSync(file)) throw new Error(`els-side-shell policy missing: ${file}`);
  const policy = parseSideShellPolicy(readFileSync(file, 'utf8'));
  if (!path) cached = policy;
  return policy;
}
