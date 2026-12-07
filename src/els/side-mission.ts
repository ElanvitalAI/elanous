// ELS-SIDE-SHELL-PTY-LOOP PR2 — the mission workbench (대표 12-02 16:2x «firecrawl 도 사용하고 github repo 도 알아서 다운로드하고
// 스크립트도 만들고 api 콜도 해서 … 미션에 해당하는 것을 shell 명령어로 만들어 나가는 것 · 캡처나 레코딩도 가능 · … 없다면
// 다운로드하고»). Design: 내부 문서 `PTY-INTELLIGENCE` §2 (the loop) · §5 (safety) · §6 (PR2 row).
// S: PR1 gave the eln one visible shell per tab (run · read · wait · capture → the tab's input line) behind one door and one
//    approval card. Everything a mission needs around it — a work folder, the plan the person can see, a missing tool,
//    a key, the second time a command sequence is needed, a recording — was still hand work.
// C: each of those was either a person's job (install by hand, paste a key, copy the output) or a hidden eln habit the
//    person could not follow; nothing bounded a runaway mission.
// Q: what is the smallest set of side-shell actions that closes the loop «mission → plan → tools → run → observe → script
//    → record → results back in the tab» without a new surface and without a second approval path?
// A: seven actions on the same `side-shell` op, all through the same door: `mission start|step|end` (a work folder from the
//    hand-workspace kit · the plan line in the panel head · ONE summary attachment at the end) · `need` (PATH check in the
//    login shell → an install plan from the YAML, never installed here: running a plan line is an ordinary held line) ·
//    `secret` (eln secret store → a 0600 file sourced and removed by the shell; the value is redacted from every answer) ·
//    `script save|list` (reuse list; running one is judged by its content) · `record start|stop` (the server's asciicast
//    recorder, mp4 when ffmpeg is there) · `snapshot` · a per-mission budget that turns the next run into ONE card.
// 세 얼굴 — 관측: the mission summary in `els ls` (panel head) · control-audit.jsonl per typed line (length ⊕ sha256) · the
//    summary artifact (goal · steps · commands · scripts · recording) · the scripts index (uses) · 판단 근거:
//    graphs/policies/els-side-shell.yaml (ask rules · read_post_hosts · budget · installers) ⊕ the door's danger table ⊕
//    the script's own lines · 수복과 인계: over budget / dangerous / script with a dangerous line → one approval card (the
//    person decides) · no installer → the plan says so (the person installs) · no secret → one English line (the person
//    adds it) · ffmpeg missing → one line, the .cast stays · a staged secret file is removed even when the line never ran.
//
// This module holds the pure parts and the action handlers; it never imports side-shell.ts at runtime (types only) — the
// op passes its own run machinery in (`MissionKit.type`).

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ElsResult } from './core.js';
import type { SideMissionPolicy, SideNeedPolicy, SideShellAskRule, SideShellPolicy } from './side-shell-policy.js';

// ── shell words (read only — nothing is expanded) ──────────────────────────────────────────────────────────────────

/** One line → its simple commands (split at ; & && | || and parentheses), each a list of words with quotes removed. Enough to
 *  read a command's own arguments; substitutions and here-docs stay as plain text. */
export function shellSegments(line: string): string[][] {
  const segments: string[][] = [];
  let words: string[] = [];
  let word = '';
  let inWord = false;
  let quote: '"' | "'" | undefined;
  const endWord = (): void => { if (inWord) words.push(word); word = ''; inWord = false; };
  const endSegment = (): void => { endWord(); if (words.length) segments.push(words); words = []; };
  for (let at = 0; at < line.length; at++) {
    const char = line[at]!;
    if (quote === "'") { if (char === "'") quote = undefined; else word += char; continue; }
    if (quote === '"') {
      if (char === '"') quote = undefined;
      else if (char === '\\' && at + 1 < line.length && '"\\$`'.includes(line[at + 1]!)) word += line[++at];
      else word += char;
      continue;
    }
    if (char === "'" || char === '"') { quote = char; inWord = true; continue; }
    if (char === '\\' && at + 1 < line.length) { word += line[++at]; inWord = true; continue; }
    if (/\s/.test(char)) { endWord(); continue; }
    if (';&|()'.includes(char)) { endSegment(); continue; }
    word += char; inWord = true;
  }
  endSegment();
  return segments;
}

/** The command words of a segment: leading `NAME=value` assignments dropped. */
const commandWords = (segment: readonly string[]): string[] => {
  let at = 0;
  while (at < segment.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(segment[at]!)) at++;
  return segment.slice(at);
};
const commandName = (word: string | undefined): string => basename(word ?? '');

// curl options that take the next word as their value (long and short).
const CURL_LONG_VALUE = new Set(['--data', '--data-raw', '--data-binary', '--data-urlencode', '--data-ascii', '--json', '--header', '--request', '--output', '--user',
  '--form', '--form-string', '--upload-file', '--user-agent', '--referer', '--cookie', '--cookie-jar', '--write-out', '--config', '--proxy', '--max-time',
  '--connect-timeout', '--retry', '--retry-delay', '--resolve', '--connect-to', '--cacert', '--cert', '--key', '--oauth2-bearer', '--interface', '--dump-header',
  '--range', '--limit-rate', '--max-filesize', '--output-dir', '--trace', '--trace-ascii', '--variable', '--expand-url', '--aws-sigv4', '--unix-socket']);
const CURL_SHORT_VALUE = new Set(['d', 'H', 'X', 'o', 'u', 'F', 'T', 'A', 'e', 'b', 'c', 'w', 'K', 'x', 'm', 'r', 'D', 'E', 'Y', 'y', 'z', 'C', 'P', 'Q', 'U']);

/** The hosts every curl in the line talks to (its URL arguments, lower-cased); undefined = no curl in the line. */
export function curlHosts(line: string): string[] | undefined {
  let sawCurl = false;
  const hosts: string[] = [];
  const hostOf = (url: string): string => {
    try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `http://${url}`).hostname.toLowerCase(); } catch { return url.toLowerCase(); }
  };
  for (const segment of shellSegments(line)) {
    const words = commandWords(segment);
    if (commandName(words[0]) !== 'curl') continue;
    sawCurl = true;
    for (let at = 1; at < words.length; at++) {
      const word = words[at]!;
      if (word === '--url') { if (words[at + 1] !== undefined) hosts.push(hostOf(words[++at]!)); continue; }
      if (word.startsWith('--url=')) { hosts.push(hostOf(word.slice('--url='.length))); continue; }
      if (word.startsWith('--')) { if (!word.includes('=') && CURL_LONG_VALUE.has(word)) at++; continue; }
      if (word.startsWith('-') && word.length > 1) {
        for (let letter = 1; letter < word.length; letter++) {
          if (!CURL_SHORT_VALUE.has(word[letter]!)) continue;
          if (letter === word.length - 1) at++;            // the value is the next word; otherwise it is attached
          break;
        }
        continue;
      }
      hosts.push(hostOf(word));
    }
  }
  return sawCurl ? hosts : undefined;
}

/** A curl line whose every target is a read API host (read_post_hosts) — its POST is a read, not a write. */
export function readOnlyPost(line: string, readHosts: readonly string[] | undefined): boolean {
  const hosts = curlHosts(line);
  return !!hosts && hosts.length > 0 && !!readHosts?.length && hosts.every((host) => readHosts.includes(host));
}

// git clone options that take the next word as their value.
const CLONE_VALUE = new Set(['--depth', '-b', '--branch', '-o', '--origin', '--template', '-c', '--config', '--reference', '--reference-if-able', '--separate-git-dir',
  '-u', '--upload-pack', '-j', '--jobs', '--filter', '--shallow-since', '--shallow-exclude', '--server-option', '--bundle-uri', '--ref-format']);
const GIT_GLOBAL_VALUE = new Set(['-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env']);

const homePath = (path: string, home: string): string => path === '~' ? home : path.startsWith('~/') ? join(home, path.slice(2)) : path;

/** Where each `git clone` in the line writes, when that is an absolute folder (an absolute or ~ destination, or any
 *  destination under an absolute `git -C`). A relative destination is not listed (it lands where the shell is). */
export function cloneDestinations(line: string, home: string): string[] {
  const out: string[] = [];
  for (const segment of shellSegments(line)) {
    const words = commandWords(segment);
    if (commandName(words[0]) !== 'git') continue;
    let base: string | undefined;
    let at = 1;
    for (; at < words.length && words[at]!.startsWith('-'); at++) {
      const word = words[at]!;
      if (word === '-C') { base = homePath(words[at + 1] ?? '', home); at++; continue; }
      if (GIT_GLOBAL_VALUE.has(word)) at++;
    }
    if (words[at] !== 'clone') continue;
    const positional: string[] = [];
    let rest = false;
    for (at++; at < words.length; at++) {
      const word = words[at]!;
      if (!rest && word === '--') { rest = true; continue; }
      if (!rest && word.startsWith('-')) { if (!word.includes('=') && CLONE_VALUE.has(word)) at++; continue; }
      positional.push(word);
    }
    if (!positional.length) continue;
    const repo = positional[0]!;
    const named = positional[1] !== undefined ? homePath(positional[1], home) : undefined;
    const dest = named ?? basename(repo.replace(/\/+$/, '')).replace(/\.git$/, '');
    if (isAbsolute(dest)) out.push(resolve(dest));
    else if (base && isAbsolute(base)) out.push(resolve(base, dest));
  }
  return out;
}

/** Is `path` the folder `root` or inside it? */
export function within(path: string, root: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel) && rel.split(sep)[0] !== '..');
}

/** The script files a line runs: `bash|sh|zsh [opts] <path>`, `. <path>`, `source <path>`, or `<path>` itself (a word with
 *  a slash). Relative paths resolve against `cwd` (unknown cwd = skipped). `bash -c '…'` runs a string, not a file. */
export function scriptRuns(line: string, cwd: string | undefined, home: string): string[] {
  const out: string[] = [];
  const add = (word: string): void => {
    const path = homePath(word, home);
    if (isAbsolute(path)) out.push(resolve(path));
    else if (cwd) out.push(resolve(cwd, path));
  };
  for (const segment of shellSegments(line)) {
    const words = commandWords(segment);
    const head = words[0];
    if (!head) continue;
    const name = commandName(head);
    if (['bash', 'sh', 'zsh', 'dash', 'ksh'].includes(name) || name === 'source' || head === '.') {
      const args = words.slice(1);
      if (args.some((arg) => /^-[a-z]*c[a-z]*$/i.test(arg))) continue;
      const file = args.find((arg) => !arg.startsWith('-') && !arg.startsWith('+'));
      if (file) add(file);
      continue;
    }
    if (head.includes('/')) add(head);
  }
  return out;
}

/** A script's lines as the classifier reads them: continuation lines joined, blank lines, comments and the shebang dropped. */
export function scriptLines(body: string): string[] {
  const joined = body.replace(/\\\r?\n/g, ' ');
  return joined.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
}

/** What the run line is checked against beyond the policy's ask rules (PR2). */
export interface SideLineContext {
  readonly readPostHosts?: readonly string[];
  /** The active mission's folder: a clone outside it asks. */
  readonly missionDir?: string;
  /** The shell's folder (relative script paths). */
  readonly cwd?: string;
  readonly home?: string;
  /** A saved script at this absolute path (its name and body), else undefined. */
  readonly script?: (path: string) => { readonly name: string; readonly body: string } | undefined;
}
export type SideLineVerdict = { readonly dangerous: boolean; readonly reason: string; readonly title?: string };

/** The PR2 part of a side-shell line's verdict, after the danger table: ask rules (with the read-host exemption), a clone
 *  outside the mission folder, a saved script judged by its own lines (`classify` = the whole line classifier). */
export function missionLineVerdict(line: string, ask: readonly SideShellAskRule[], ctx: SideLineContext, classify: (line: string) => SideLineVerdict): SideLineVerdict {
  for (const rule of ask) {
    rule.re.lastIndex = 0;
    if (!rule.re.test(line)) continue;
    if (rule.readHostsExempt && readOnlyPost(line, ctx.readPostHosts)) continue;
    return { dangerous: true, reason: rule.reason };
  }
  const home = ctx.home ?? process.env.HOME ?? '/';
  if (ctx.missionDir && cloneDestinations(line, home).some((dest) => !within(dest, ctx.missionDir!))) return { dangerous: true, reason: 'clones outside the mission folder' };
  if (ctx.script) {
    for (const path of scriptRuns(line, ctx.cwd, home)) {
      const saved = ctx.script(path);
      if (!saved) continue;
      for (const one of scriptLines(saved.body)) {
        const got = classify(one);
        if (got.dangerous) return { dangerous: true, reason: `script ${saved.name} contains: ${got.reason}` };
      }
    }
  }
  return { dangerous: false, reason: 'safe' };
}

// ── mission ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const STEP_STATUSES = ['doing', 'done', 'blocked'] as const;
export type StepStatus = 'todo' | (typeof STEP_STATUSES)[number];
export interface MissionStep { readonly title: string; status: StepStatus; note?: string }
export interface Mission {
  readonly goal: string;
  readonly steps: MissionStep[];
  readonly dir: string;
  readonly startedAt: number;
  commands: number;
  network: number;
  readonly scripts: string[];
  recording?: string;
  recordingStartedAt?: number;
  recordingEndedAt?: number;
  video?: string;
}
/** What `els ls` carries per side shell (the panel head line is built from it). */
export interface MissionSummary {
  readonly goal: string;
  readonly total: number;
  readonly done: number;
  readonly current?: { readonly index: number; readonly title: string };
  readonly blocked?: string;
  readonly folder: string;
  readonly commands: number;
}

export function missionSummary(mission: Mission): MissionSummary {
  const steps = mission.steps;
  // The current step: the one being done, else a blocked one, else the first not started (none = all done).
  const first = (status: StepStatus): number => steps.findIndex((step) => step.status === status);
  const at = [first('doing'), first('blocked'), first('todo')].find((index) => index >= 0) ?? -1;
  const blocked = steps.find((step) => step.status === 'blocked');
  return {
    goal: mission.goal, total: steps.length, done: steps.filter((step) => step.status === 'done').length,
    ...(at >= 0 ? { current: { index: at + 1, title: steps[at]!.title } } : {}),
    ...(blocked ? { blocked: blocked.note || blocked.title } : {}),
    folder: mission.dir, commands: mission.commands,
  };
}

/** The panel head line: «◆ <goal> · 2/5 <current step> · ⚠ blocked: <note>». */
export function missionLine(summary: MissionSummary): string {
  const where = summary.total === 0 ? '' : summary.current ? ` · ${summary.current.index}/${summary.total} ${summary.current.title}` : ` · ${summary.done}/${summary.total} done`;
  return `◆ ${summary.goal}${where}${summary.blocked ? ` · ⚠ blocked: ${summary.blocked}` : ''}`;
}

/** The mission's budget verdict for the next line: undefined = within budget, else the card's head
 *  «Over the mission budget (commands 40/40)». */
export function budgetHold(mission: Mission, policy: SideMissionPolicy, line: string, now: number): string | undefined {
  const budget = policy.budget;
  if (mission.commands >= budget.commands) return `Over the mission budget (commands ${mission.commands}/${budget.commands})`;
  const minutes = Math.floor((now - mission.startedAt) / 60_000);
  if (minutes >= budget.minutes) return `Over the mission budget (minutes ${minutes}/${budget.minutes})`;
  if (mission.network >= budget.networkCommands && policy.network.test(line)) return `Over the mission budget (network commands ${mission.network}/${budget.networkCommands})`;
  return undefined;
}

const oneLine = (value: unknown): string => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim() : '';

const MARK: Readonly<Record<StepStatus, string>> = { todo: '○', doing: '▶', done: '✓', blocked: '⚠' };

/** The summary artifact: goal · folder · steps with status · commands run · scripts saved · recording · the eln's own text. */
export function missionReport(mission: Mission, input: { readonly summary: string; readonly endedAt: number }): string {
  const steps = mission.steps.length
    ? mission.steps.map((step, at) => `${at + 1}. ${MARK[step.status]} ${step.title}${step.status === 'blocked' ? ` — blocked${step.note ? `: ${step.note}` : ''}` : step.note ? ` — ${step.note}` : ''}`).join('\n')
    : '(no steps)';
  const lines = [
    `# Mission: ${mission.goal}`, '',
    `- Folder: ${mission.dir}`,
    `- Started: ${new Date(mission.startedAt).toISOString()} · ended: ${new Date(input.endedAt).toISOString()}`,
    `- Commands run: ${mission.commands} (network: ${mission.network})`,
    `- Scripts saved: ${mission.scripts.length ? mission.scripts.join(', ') : 'none'}`,
    `- Recording: ${mission.recording ?? 'none'}`,
    ...(mission.video ? [`- Video: ${mission.video}`] : []),
    '', '## Steps', '', steps,
    ...(input.summary.trim() ? ['', '## Summary', '', input.summary.replace(/\s+$/, '')] : []),
  ];
  return `${lines.join('\n')}\n`;
}

// ── tools · install plan ───────────────────────────────────────────────────────────────────────────────────────────

/** A command name `need` may look up (also what reaches the login shell — nothing else is ever typed there). */
export const NEED_NAME = /^[A-Za-z0-9._+-]{1,64}$/;

/** The install plan for a missing command: one line per PRESENT installer, in the policy's order (user area first). */
export function installPlan(name: string, need: SideNeedPolicy, present: ReadonlySet<string>): Array<{ readonly installer: string; readonly line: string }> {
  const tool = Object.hasOwn(need.tools, name) ? need.tools[name] : undefined;
  return need.installers.flatMap((installer) => {
    if (!present.has(installer.check)) return [];
    const pkg = typeof tool === 'string' ? (installer.anyTool ? tool : undefined)
      : tool ? (Object.hasOwn(tool, installer.name) ? tool[installer.name] : undefined)
        : installer.anyTool ? name : undefined;
    return pkg ? [{ installer: installer.name, line: installer.line.split('{package}').join(pkg) }] : [];
  });
}

/** Which of `names` the person's login shell finds (`$SHELL -lc 'command -v …'`, bounded by `timeoutMs`); name → path. A
 *  shell that does not speak POSIX (fish …) is replaced by /bin/sh. Names must match NEED_NAME (anything else is dropped). */
export function loginShellWhich(names: readonly string[], options: { readonly shell?: string; readonly timeoutMs: number }): Promise<Map<string, string>> {
  const safe = [...new Set(names.filter((name) => NEED_NAME.test(name)))];
  const found = new Map<string, string>();
  if (!safe.length) return Promise.resolve(found);
  const given = options.shell?.trim() || '/bin/sh';
  const shell = ['bash', 'zsh', 'sh', 'dash', 'ksh'].includes(basename(given)) ? given : '/bin/sh';
  const script = `for n in ${safe.map((name) => `'${name}'`).join(' ')}; do p=$(command -v "$n" 2>/dev/null) && printf '\\n@@need\\t%s\\t%s\\n' "$n" "$p"; done; exit 0`;
  return new Promise((resolveDone) => {
    let out = '';
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const line of out.split('\n')) { const hit = /^@@need\t([^\t]+)\t(.+)$/.exec(line); if (hit && safe.includes(hit[1]!)) found.set(hit[1]!, hit[2]!.trim()); }
      resolveDone(found);
    };
    let child: ReturnType<typeof spawn>;
    try { child = spawn(shell, ['-lc', script], { stdio: ['ignore', 'pipe', 'ignore'], env: process.env }); }
    catch { finish(); return; }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } finish(); }, Math.max(1, options.timeoutMs));
    child.stdout?.on('data', (chunk: Buffer) => { out += chunk.toString('utf8'); });
    child.on('error', finish);
    child.on('close', finish);
  });
}

// ── secrets ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const SECRET_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/** `firecrawl-api-key` → `FIRECRAWL_API_KEY` (a leading digit gets `_`). */
export function envNameFor(secret: string): string {
  const name = secret.split('/').pop()!.replace(/^cred:/, '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return /^[0-9]/.test(name) ? `_${name}` : name || 'SECRET';
}
export const shellQuote = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`;

/** Every injected value → `[secret:NAME]` (longest first, so a value inside another never leaks a tail). */
export function redactSecrets(text: string, secrets: readonly { readonly name: string; readonly value: string }[] | undefined): string {
  if (!secrets?.length) return text;
  let out = text;
  for (const one of [...secrets].sort((a, b) => b.value.length - a.value.length)) {
    if (!one.value) continue;
    out = out.split(one.value).join(`[secret:${one.name}]`);
    const escaped = JSON.stringify(one.value).slice(1, -1);
    if (escaped !== one.value) out = out.split(escaped).join(`[secret:${one.name}]`);
  }
  return out;
}

// ── scripts ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const SCRIPT_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;
export interface ScriptEntry { readonly description: string; readonly created: string; readonly uses: number }
const INDEX = 'index.json';

export function readScriptIndex(dir: string): Record<string, ScriptEntry> {
  try {
    const raw = JSON.parse(readFileSync(join(dir, INDEX), 'utf8')) as unknown;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, ScriptEntry> : {};
  } catch { return {}; }
}
function writeScriptIndex(dir: string, index: Record<string, ScriptEntry>): void {
  const tmp = join(dir, `${INDEX}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(index, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, join(dir, INDEX));
}

/** Save (or replace) a script: `<dir>/<name>.sh` 0700 with a shebang when it has none; the index keeps its first `created`
 *  and its `uses`. Answers the path or an English refusal. */
export function saveScript(dir: string, limits: SideShellPolicy['script'], input: { readonly name?: unknown; readonly body?: unknown; readonly description?: unknown }, now: number): { readonly path: string } | string {
  const name = typeof input.name === 'string' ? input.name : '';
  if (!SCRIPT_NAME.test(name)) return 'script save: the name is lowercase letters, digits and dashes (at most 41)';
  const body = typeof input.body === 'string' ? input.body : '';
  if (!body.trim()) return 'script save: the body is required';
  if (Buffer.byteLength(body, 'utf8') > limits.maxBytes) return `script save: the body is larger than ${limits.maxBytes} bytes`;
  const description = oneLine(input.description);
  if (!description) return 'script save: a one-line description is required (it is what the reuse list shows)';
  if (description.length > limits.descriptionMaxChars) return `script save: the description is longer than ${limits.descriptionMaxChars} characters`;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${name}.sh`);
  writeFileSync(path, body.startsWith('#!') ? body : `#!/usr/bin/env bash\n${body}`, { mode: 0o700 });
  try { chmodSync(path, 0o700); } catch { /* written */ }
  const index = readScriptIndex(dir);
  index[name] = { description, created: index[name]?.created ?? new Date(now).toISOString(), uses: index[name]?.uses ?? 0 };
  writeScriptIndex(dir, index);
  return { path };
}

/** The saved script at `path` (only `<dir>/<name>.sh` of a known name), else undefined. */
export function savedScriptAt(dir: string, path: string): { readonly name: string; readonly body: string } | undefined {
  if (resolve(path) !== resolve(dir, basename(path))) return undefined;
  const name = basename(path).replace(/\.sh$/, '');
  if (!SCRIPT_NAME.test(name) || basename(path) !== `${name}.sh`) return undefined;
  if (!Object.hasOwn(readScriptIndex(dir), name)) return undefined;
  try { return { name, body: readFileSync(join(dir, `${name}.sh`), 'utf8') }; } catch { return undefined; }
}

export function noteScriptUse(dir: string, name: string): void {
  const index = readScriptIndex(dir);
  const entry = index[name];
  if (!entry) return;
  index[name] = { ...entry, uses: entry.uses + 1 };
  try { writeScriptIndex(dir, index); } catch { /* the count is a hint */ }
}

/** The reuse list: most used first, then by name. */
export function listScripts(dir: string): Array<{ readonly name: string; readonly path: string } & ScriptEntry> {
  return Object.entries(readScriptIndex(dir))
    .filter(([name]) => SCRIPT_NAME.test(name) && existsSync(join(dir, `${name}.sh`)))
    .map(([name, entry]) => ({ name, path: join(dir, `${name}.sh`), description: entry.description, created: entry.created, uses: entry.uses }))
    .sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name));
}

// ── recording → mp4 frames ─────────────────────────────────────────────────────────────────────────────────────────

/** An asciicast v2 text → screens to draw (the last `rows` lines of the output so far), sampled evenly: at most `maxFrames`,
 *  `fps` apart while that fits. Pure — the server hands them to the mp4 encoder. */
export function castFrames(cast: string, options: { readonly fps: number; readonly maxFrames: number }): { readonly cols: number; readonly rows: number; readonly frames: string[] } {
  const lines = cast.split('\n').filter((line) => line.trim());
  let cols = 80;
  let rows = 24;
  try { const head = JSON.parse(lines[0] ?? '{}') as { width?: unknown; height?: unknown }; if (typeof head.width === 'number') cols = head.width; if (typeof head.height === 'number') rows = head.height; } catch { /* default size */ }
  const events: Array<[number, string]> = [];
  for (const line of lines.slice(1)) {
    try { const event = JSON.parse(line) as unknown; if (Array.isArray(event) && typeof event[0] === 'number' && event[1] === 'o' && typeof event[2] === 'string') events.push([event[0], event[2]]); } catch { /* skip */ }
  }
  const duration = events.length ? events[events.length - 1]![0] : 0;
  const count = Math.max(1, Math.min(options.maxFrames, Math.ceil(duration * options.fps) + 1));
  const frames: string[] = [];
  let text = '';
  let next = 0;
  for (let frame = 0; frame < count; frame++) {
    const at = count === 1 ? duration : (duration * frame) / (count - 1);
    while (next < events.length && events[next]![0] <= at) text += events[next++]![1];
    frames.push(text.replace(/\r\n/g, '\n').split('\n').slice(-rows).join('\n'));
  }
  return { cols, rows, frames };
}

// ── the action handlers ────────────────────────────────────────────────────────────────────────────────────────────

/** Ports the PR2 actions use (server.ts builds them; tests inject fakes). Absent = «not available here». */
export interface MissionPorts {
  /** A new mission work folder (the hand-workspace kit's `makeJobScratch('mission')`). */
  readonly missionDir?: () => string;
  /** Which of `names` are on the person's login-shell PATH (name → path). */
  readonly which?: (names: readonly string[]) => Promise<ReadonlyMap<string, string>>;
  /** A value from the eln secret store (undefined = none). */
  readonly secret?: (name: string) => Promise<string | undefined>;
  /** Where a secret is staged for one `.` (0700 folder · each file 0600 · removed by the typed line). */
  readonly secretsDir?: string;
  /** The saved scripts (`<state>/side-shell/scripts`). */
  readonly scriptsDir?: string;
  /** The server's asciicast recorder on a pane; stop answers the saved .cast (cleaned by `clean` first). */
  readonly record?: {
    readonly start: (pane: string) => Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;
    readonly stop: (pane: string, clean: (cast: string) => string) => Promise<{ readonly ok: true; readonly path: string } | { readonly ok: false; readonly message: string }>;
  };
  /** An mp4 beside the .cast when ffmpeg is there; `note` = one line why not (never a failure). */
  readonly video?: (castPath: string) => Promise<{ readonly path?: string; readonly note?: string }>;
  /** The pane's screen as an SVG file (the `snapshot` op). */
  readonly snapshot?: (pane: string) => Promise<{ readonly ok: true; readonly path: string } | { readonly ok: false; readonly message: string }>;
}

/** The per-shell memory PR2 adds (side-shell.ts SideShellState extends it). */
export interface MissionState { mission?: Mission; completed?: { mission: Mission; endedAt: number; files: readonly string[] }; secrets?: Array<{ readonly name: string; readonly value: string }>; recording?: boolean }

/** What a handler gets from the op: the shell, the policy, its run machinery and its artifact/attach ports. */
export interface MissionKit {
  readonly policy: SideShellPolicy;
  readonly ports: MissionPorts & {
    readonly now: () => number;
    readonly save: (name: string, body: string) => string;
    readonly attach: (pane: string, paths: readonly string[]) => Promise<{ readonly ok: boolean }>;
  };
  readonly state: MissionState;
  /** The tab's shell pane (undefined = not running — only `need` and `script` work without it). */
  readonly pane?: string;
  /** The asking eln tab (attach target). */
  readonly tab?: string;
  /** Type one line into the shell through the door (internal = not a mission command: no budget) and wait for it. */
  readonly type: (text: string, internal: boolean) => Promise<Record<string, unknown>>;
  /** The artifact file name for a title (side-shell.ts artifactName). */
  readonly artifactName: (at: number, title: string) => string;
}

export interface MissionRequest {
  readonly action: 'mission' | 'need' | 'secret' | 'script' | 'record' | 'snapshot';
  readonly sub?: unknown;
  readonly goal?: unknown;
  readonly steps?: unknown;
  readonly index?: unknown;
  readonly status?: unknown;
  readonly note?: unknown;
  readonly summary?: unknown;
  readonly attach?: unknown;
  readonly name?: unknown;
  readonly env?: unknown;
  readonly body?: unknown;
  readonly description?: unknown;
}

const ok = (body: Record<string, unknown>): ElsResult => ({ exitCode: 0, message: JSON.stringify({ ok: true, ...body }) });
const no = (exitCode: 1 | 2, message: string, extra: Record<string, unknown> = {}): ElsResult => ({ exitCode, message: JSON.stringify({ ok: false, message, ...extra }) });
const subOf = (request: MissionRequest, allowed: readonly string[]): string | undefined => typeof request.sub === 'string' && allowed.includes(request.sub) ? request.sub : undefined;

/** One PR2 action. */
export async function serveMissionAction(kit: MissionKit, request: MissionRequest): Promise<ElsResult> {
  switch (request.action) {
    case 'mission': return mission(kit, request);
    case 'need': return need(kit, request);
    case 'secret': return secret(kit, request);
    case 'script': return script(kit, request);
    case 'record': return record(kit, request);
    case 'snapshot': {
      if (!kit.ports.snapshot || !kit.pane) return no(1, kit.pane ? 'snapshot is not available here' : 'the side shell is not running');
      const got = await kit.ports.snapshot(kit.pane);
      return got.ok ? ok({ pane: kit.pane, path: got.path }) : no(1, got.message);
    }
  }
  return no(2, 'side shell: unknown action');
}

async function mission(kit: MissionKit, request: MissionRequest): Promise<ElsResult> {
  const sub = subOf(request, ['start', 'step', 'end']);
  const limits = kit.policy.mission;
  if (!sub) return no(2, 'side shell mission: sub must be start · step · end');
  if (sub === 'start') {
    if (kit.state.mission) return no(1, `a mission is already running («${kit.state.mission.goal}») — end it first`);
    const goal = oneLine(request.goal);
    if (!goal) return no(2, 'mission start: the goal is required (one line)');
    if (goal.length > limits.goalMaxChars) return no(2, `mission start: the goal is longer than ${limits.goalMaxChars} characters`);
    const raw = request.steps === undefined ? [] : Array.isArray(request.steps) ? request.steps : undefined;
    if (!raw) return no(2, 'mission start: steps must be a list of one-line steps');
    const steps = raw.map(oneLine);
    if (steps.some((step) => !step)) return no(2, 'mission start: a step is empty');
    if (steps.length > limits.stepsMax) return no(2, `mission start: at most ${limits.stepsMax} steps`);
    if (steps.some((step) => step.length > limits.stepMaxChars)) return no(2, `mission start: a step is longer than ${limits.stepMaxChars} characters`);
    if (!kit.ports.missionDir) return no(1, 'missions are not available here');
    let dir: string;
    try { dir = kit.ports.missionDir(); }
    catch (error) { return no(1, `could not make the mission folder (${error instanceof Error ? error.message.slice(0, 120) : 'error'})`); }
    kit.state.mission = { goal, steps: steps.map((title, at) => ({ title, status: at === 0 ? 'doing' : 'todo' })), dir, startedAt: kit.ports.now(), commands: 0, network: 0, scripts: [] };
    const typed = await kit.type(`cd -- ${shellQuote(dir)}`, true);
    if (typed.ok !== true) { kit.state.mission = undefined; return no(1, `mission not started: ${String(typed.message ?? 'the shell did not take the cd')}`); }
    return ok({ pane: typed.pane, folder: dir, mission: missionSummary(kit.state.mission),
      next: 'Work inside this folder; mark progress with mission step (index, status doing|done|blocked); finish with mission end (summary).' });
  }
  const current = kit.state.mission;
  if (!current) return no(1, 'no mission is running in this tab\'s side shell — mission start first');
  if (sub === 'step') {
    const index = typeof request.index === 'number' && Number.isInteger(request.index) ? request.index : NaN;
    if (!(index >= 1 && index <= current.steps.length)) return no(2, `mission step: index is 1…${current.steps.length}`);
    const status = typeof request.status === 'string' && (STEP_STATUSES as readonly string[]).includes(request.status) ? request.status as StepStatus : undefined;
    if (!status) return no(2, 'mission step: status is doing · done · blocked');
    const note = oneLine(request.note);
    if (note.length > limits.noteMaxChars) return no(2, `mission step: the note is longer than ${limits.noteMaxChars} characters`);
    const step = current.steps[index - 1]!;
    if (status === 'doing') for (const other of current.steps) if (other !== step && other.status === 'doing') other.status = 'todo';
    step.status = status;
    if (note) step.note = note; else if (status !== 'blocked') delete step.note;
    // A finished step hands «doing» to the next open one, so the panel head always names what is going on.
    if (status === 'done' && !current.steps.some((one) => one.status === 'doing')) {
      const following = current.steps.find((one, at) => at > index - 1 && one.status === 'todo');
      if (following) following.status = 'doing';
    }
    return ok({ mission: missionSummary(current) });
  }
  // end: stop a running recording (its .cast joins the attachment), write the summary, attach once.
  const text = typeof request.summary === 'string' ? request.summary : '';
  if (Buffer.byteLength(text, 'utf8') > limits.summaryMaxBytes) return no(2, `mission end: the summary is larger than ${limits.summaryMaxBytes} bytes`);
  let recordNote: string | undefined;
  if (kit.state.recording && kit.pane) {
    const stopped = await stopRecording(kit, kit.pane);
    if (stopped.ok !== true) recordNote = String(stopped.message ?? 'the recording did not stop');
  }
  const at = kit.ports.now();
  let path: string;
  try { path = kit.ports.save(kit.artifactName(at, `mission ${current.goal}`), redactSecrets(missionReport(current, { summary: text, endedAt: at }), kit.state.secrets)); }
  catch (error) { return no(1, `could not write the mission summary (${error instanceof Error ? error.message.slice(0, 80) : 'error'})`); }
  kit.state.mission = undefined;
  const files = [path, ...(current.recording ? [current.recording] : []), ...(current.video ? [current.video] : [])];
  kit.state.completed = { mission: current, endedAt: at, files };
  const body: Record<string, unknown> = { path, files, folder: current.dir, mission: { ...missionSummary(current) }, ...(recordNote ? { recordNote } : {}) };
  if (request.attach === false) return ok(body);
  if (!kit.tab) return ok({ ...body, attached: { ok: false, reason: 'no-eln', message: 'No eln tab to attach to' } });
  const attached = await kit.ports.attach(kit.tab, files);
  return { exitCode: attached.ok ? 0 : 1, message: JSON.stringify({ ok: attached.ok, ...body, attached }) };
}

async function need(kit: MissionKit, request: MissionRequest): Promise<ElsResult> {
  const name = typeof request.name === 'string' ? request.name.trim() : '';
  if (!NEED_NAME.test(name)) return no(2, 'side shell need: a command name (letters, digits, . _ + -)');
  if (!kit.ports.which) return no(1, 'tool lookup is not available here');
  const policy = kit.policy.need;
  const found = await kit.ports.which([name, ...policy.installers.map((one) => one.check)]);
  const path = found.get(name);
  if (path) return ok({ command: name, found: true, path });
  const plan = installPlan(name, policy, new Set(found.keys()));
  return ok({ command: name, found: false, plan,
    next: plan.length ? 'SideShell run ONE plan line (the first is preferred) — installing asks the person once on an approval card.' : `No installer on this machine can add ${name} — ask the person to install it.` });
}

async function secret(kit: MissionKit, request: MissionRequest): Promise<ElsResult> {
  const name = typeof request.name === 'string' ? request.name.trim() : '';
  if (!SECRET_NAME.test(name)) return no(2, 'side shell secret: the secret name from the eln secret store');
  const env = typeof request.env === 'string' && request.env.trim() ? request.env.trim() : envNameFor(name);
  if (!ENV_NAME.test(env)) return no(2, 'side shell secret: env must be a variable name (letters, digits, _)');
  if (!kit.ports.secret || !kit.ports.secretsDir) return no(1, 'secrets are not available here');
  if (!kit.pane) return no(1, 'the side shell is not running');
  let value: string | undefined;
  try { value = await kit.ports.secret(name); } catch { return no(1, 'could not read the eln secret store'); }
  if (!value) return no(1, `no secret «${name}» in the eln secret store — ask the person to add it`);
  if (value.length < kit.policy.secret.minChars) return no(1, `the secret «${name}» is shorter than ${kit.policy.secret.minChars} characters — it cannot be hidden on screen`);
  if (value.includes('\u0000')) return no(1, `the secret «${name}» cannot be put in a shell variable`);
  // Remember it first: whatever the shell prints from now on is redacted, even the answer to this very line.
  kit.state.secrets = [...(kit.state.secrets ?? []).filter((one) => one.name !== name), { name, value }];
  const dir = kit.ports.secretsDir;
  const file = join(dir, `${randomBytes(8).toString('hex')}.sh`);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { chmodSync(dir, 0o700); } catch { /* not ours */ }
    writeFileSync(file, `export ${env}=${shellQuote(value)}\n`, { mode: 0o600 });
    const typed = await kit.type(`. ${shellQuote(file)} && rm -f ${shellQuote(file)}`, true);
    if (typed.ok !== true) return no(1, `the secret was not set: ${String(typed.message ?? 'the shell did not take the line')}`);
    return ok({ name, env, note: `$${env} is set in this tab's side shell; the value is never shown (answers say [secret:${name}]). Use it (a header), never print it.` });
  } catch (error) {
    return no(1, `the secret was not set (${error instanceof Error ? error.message.slice(0, 80) : 'error'})`);
  } finally {
    try { if (existsSync(file)) unlinkSync(file); } catch { /* best effort */ }
  }
}

async function script(kit: MissionKit, request: MissionRequest): Promise<ElsResult> {
  const sub = subOf(request, ['save', 'list']);
  if (!sub) return no(2, 'side shell script: sub must be save · list');
  const dir = kit.ports.scriptsDir;
  if (!dir) return no(1, 'saved scripts are not available here');
  if (sub === 'list') return ok({ scripts: listScripts(dir) });
  let saved: { readonly path: string } | string;
  try { saved = saveScript(dir, kit.policy.script, request, kit.ports.now()); }
  catch (error) { return no(1, `could not save the script (${error instanceof Error ? error.message.slice(0, 80) : 'error'})`); }
  if (typeof saved === 'string') return no(2, saved);
  const name = String(request.name);
  if (kit.state.mission && !kit.state.mission.scripts.includes(name)) kit.state.mission.scripts.push(name);
  return ok({ name, path: saved.path, run: `bash ${shellQuote(saved.path)}` });
}

async function stopRecording(kit: MissionKit, pane: string): Promise<Record<string, unknown>> {
  if (!kit.ports.record) return { ok: false, message: 'recording is not available here' };
  const stopped = await kit.ports.record.stop(pane, (cast) => redactSecrets(cast, kit.state.secrets));
  kit.state.recording = false;
  if (!stopped.ok) return { ok: false, message: stopped.message };
  const video = kit.ports.video ? await kit.ports.video(stopped.path) : { note: 'mp4 rendering is not available here — the .cast plays with asciinema' };
  if (kit.state.mission) { kit.state.mission.recordingEndedAt = kit.ports.now(); kit.state.mission.recording = stopped.path; if (video.path) kit.state.mission.video = video.path; else delete kit.state.mission.video; }
  return { ok: true, pane, path: stopped.path, ...(video.path ? { mp4: video.path } : {}), ...(video.note ? { mp4Note: video.note } : {}) };
}

async function record(kit: MissionKit, request: MissionRequest): Promise<ElsResult> {
  const sub = subOf(request, ['start', 'stop']);
  if (!sub) return no(2, 'side shell record: sub must be start · stop');
  if (!kit.pane) return no(1, 'the side shell is not running');
  if (!kit.ports.record) return no(1, 'recording is not available here');
  if (sub === 'start') {
    if (kit.state.recording) return no(1, 'the side shell is already being recorded — record stop first');
    const started = await kit.ports.record.start(kit.pane);
    if (!started.ok) return no(1, started.message);
    kit.state.recording = true;
    if (kit.state.mission) {
      kit.state.mission.recordingStartedAt = kit.ports.now();
      delete kit.state.mission.recordingEndedAt;
    }
    return ok({ pane: kit.pane, recording: true });
  }
  if (!kit.state.recording) return no(1, 'the side shell is not being recorded — record start first');
  const stopped = await stopRecording(kit, kit.pane);
  return stopped.ok === true ? ok(stopped) : no(1, String(stopped.message));
}
