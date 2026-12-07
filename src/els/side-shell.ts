// ELS-SIDE-SHELL-PTY-LOOP (대표 12-02 16:1x «els 환경이라면 RIGHT sidetab 을 컨트롤 가능하게 · shell 이 있다면 이곳을 pty
// 인텔리전스를 실행하는 공간이 되어 결과물을 생성하고 다시 eln 창에다가 넣을 수 있는 선순환»). Design: 내부 문서 `PTY-INTELLIGENCE`.
// S: the right panel's shell view (#41961) is a real PTY in the hidden workspace `els-side`, and eln-attach (#41971) puts a
//    file into an eln tab's input line. A person can type in the panel; the eln beside it cannot touch it.
// C: the eln that should run commands where the person watches has only its own invisible Bash; what the panel printed
//    never reaches the eln without copy-paste.
// Q: how does the eln drive that very shell (visibly, with dangerous lines asked once), read what it printed, and hand the
//    result back as an attachment — and how does a person send the panel's output to the eln with one key?
// A: ONE server op `side-shell` owns the side shell for every caller: run (typed as is — the person sees it — through the
//    els door: danger table ⊕ graphs/policies/els-side-shell.yaml → one approval card #42009, keyed to the asking eln
//    tab) · wait (event-driven: output quiet ⊕ the server's 1 s foreground probe) · read (screen ⊕ scrollback) · cwd · stop
//    · status · capture (an artifact file + eln-attach). The eln tool SideShell and the els keys ctrl+b y / Y are clients.
// 세 얼굴 — 관측: control-audit.jsonl (every run/hold · text as length+sha256) · artifact files · card answer records ·
//    `els pane read` · 판단 근거: the door's danger table ⊕ the policy YAML · the card verifier · 수복과 인계: card timeout →
//    not sent (fail closed) + a toast · side shell gone → made again on the next run · busy shell → refused with the reason
//    (never typed into a running program) · capture/attach failure → one English line, never a silent drop.

import { classifyInputLine, type ControlOutcome } from './control.js';
import type { ElsResult } from './core.js';
import { diagnoseLastBlock } from '../kit/pty-intel/diagnose.js';
import type { ElnAttachResult } from './eln-attach.js';
import { budgetHold, missionLineVerdict, missionSummary, noteScriptUse, redactSecrets, savedScriptAt, scriptRuns, serveMissionAction, type MissionPorts, type MissionRequest, type MissionState, type SideLineContext, type SideLineVerdict } from './side-mission.js';
import type { SideShellAskRule, SideShellPolicy } from './side-shell-policy.js';

/** The reserved workspace that holds the side shell pane (hidden from the side list, tabs and tiles). */
export const SIDE_SHELL_WS = 'els-side';
export const SIDE_SHELL_TITLE = 'side-shell';

export const SIDE_SHELL_ACTIONS = ['status', 'run', 'read', 'wait', 'cwd', 'stop', 'capture', 'ensure', 'mission', 'need', 'secret', 'script', 'record', 'snapshot', 'diagnose'] as const;
export type SideShellAction = (typeof SIDE_SHELL_ACTIONS)[number];
export const CAPTURE_KINDS = ['text', 'selection', 'last', 'screen'] as const;
export type CaptureKind = (typeof CAPTURE_KINDS)[number];

/** The wire request (server.ts ElsRequest). `pane` (capture's attach target) is honoured for a person's call only. */
export interface SideShellRequest {
  readonly op: 'side-shell';
  readonly action: SideShellAction;
  readonly text?: string;
  readonly lines?: number;
  readonly timeoutMs?: number;
  readonly wait?: boolean;
  readonly path?: string;
  readonly what?: CaptureKind;
  readonly title?: string;
  readonly attach?: boolean;
  readonly pane?: string;
  // PR2 · the mission workbench (side-mission.ts): mission start|step|end · need · secret · script save|list · record start|stop.
  readonly sub?: string;
  readonly goal?: string;
  readonly steps?: readonly string[];
  readonly index?: number;
  readonly status?: string;
  readonly note?: string;
  readonly summary?: string;
  readonly name?: string;
  readonly env?: string;
  readonly body?: string;
  readonly description?: string;
}

/** Who asks: a person (the els owner view, a CLI) or an eln pane (its verified pane id and folder). `pair` = whose shell
 *  (ELN-INPUT-API §4 · 대표 12-02 17:1x «활성 탭과 짝»): an eln tab's own shell; absent = the shared shell of non-eln tabs. */
export interface SideShellCaller { readonly human: boolean; readonly pane?: string; readonly cwd?: string; readonly pair?: string }

export interface SideShellRow { readonly pane: string; readonly workspace: string; readonly title?: string; readonly state?: string; readonly kind?: string; readonly cwd?: string; readonly ptyId?: string }

// ── pure helpers ───────────────────────────────────────────────────────────────────────────────────────────────────

/** An eln tab's own side shell is titled `side-shell:<tab pane>`; the shared shell (non-eln tabs) is plain `side-shell`. */
export const sideShellTitle = (pair?: string): string => pair ? `${SIDE_SHELL_TITLE}:${pair}` : SIDE_SHELL_TITLE;
/** The tab a side shell belongs to (undefined = the shared shell or not a side shell). */
export function sideShellPair(title: string | undefined): string | undefined {
  return /^side-shell:([A-Za-z0-9_-]{1,64})$/.exec(title ?? '')?.[1];
}
const liveSide = (row: SideShellRow): boolean => row.workspace === SIDE_SHELL_WS && row.state !== 'exited' && row.ptyId !== '';
/** Every live side shell row (per-tab and shared). */
export function sideShellRows(rows: readonly SideShellRow[]): SideShellRow[] {
  return rows.filter((row) => liveSide(row) && ((row.title ?? '') === SIDE_SHELL_TITLE || sideShellPair(row.title) !== undefined));
}
/** The live side shell of a tab (`pair`) or the shared one (no pair). */
export function sideShellRow(rows: readonly SideShellRow[], pair?: string): SideShellRow | undefined {
  const title = sideShellTitle(pair);
  return rows.find((row) => liveSide(row) && (row.title ?? '') === title);
}

/** Side shells to close (ELN-INPUT-API §4 «고아 0»): a tab's shell whose tab is gone or exited, and any shell idle (no
 *  output, shell in the foreground) for longer than `idleMs`. The shared shell closes only when idle. */
export function staleSideShells(rows: readonly SideShellRow[], facts: { readonly tabAlive: (pane: string) => boolean; readonly lastOutputAt: (pane: string) => number | undefined; readonly busy: (pane: string) => boolean; readonly now: number; readonly idleMs: number }): Array<{ readonly pane: string; readonly reason: 'tab-closed' | 'idle'; readonly busy: boolean }> {
  return sideShellRows(rows).flatMap((row): Array<{ readonly pane: string; readonly reason: 'tab-closed' | 'idle'; readonly busy: boolean }> => {
    const pair = sideShellPair(row.title);
    const busy = facts.busy(row.pane);
    if (pair && !facts.tabAlive(pair)) return [{ pane: row.pane, reason: 'tab-closed', busy }];
    const last = facts.lastOutputAt(row.pane);
    if (!busy && last !== undefined && facts.now - last > facts.idleMs) return [{ pane: row.pane, reason: 'idle', busy }];
    return [];
  });
}

// Harmless redirections the door's overwrite rule would hold: stderr into stdout, output into /dev/null.
const HARMLESS_REDIRECT = /(?:^|\s)(?:\d?>&\d|&>\s*\/dev\/null|\d?>{1,2}\s*\/dev\/null)(?=\s|$)/g;

/** A side-shell line: the door's danger table (on the line with harmless redirections removed) ⊕ the policy's ask rules
 *  ⊕ (PR2, with `ctx`) a curl POST to a read host is a read · a clone outside the mission folder asks · a saved script is
 *  judged by its own lines. Anything else runs without a person (security relaxed by default — the person watches the
 *  panel). Fail closed on an empty or multi-line text. The reason never quotes the line. */
export function classifySideShellLine(text: string, ask: readonly SideShellAskRule[], ctx: SideLineContext = {}): { readonly dangerous: true; readonly reason: string } | { readonly dangerous: false; readonly reason: 'safe' } {
  if (/[\n\r\u0000]/.test(text)) return { dangerous: true, reason: 'a side shell line is one line' };
  const line = text.trim();
  if (!line) return { dangerous: true, reason: 'empty command cannot be classified' };
  const base = classifyInputLine(line.replace(HARMLESS_REDIRECT, ' '));
  if (base.dangerous) return base;
  // A saved script's own lines are judged without the script rule (a script never vouches for another script).
  const inner = { ...ctx, script: undefined };
  const more = missionLineVerdict(line, ask, ctx, (one) => classifySideShellLine(one, ask, inner));
  return more.dangerous ? { dangerous: true, reason: more.reason } : { dangerous: false, reason: 'safe' };
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[P^_][^\x1b]*(?:\x1b\\)?|\x1b[()*+][0-9A-Za-z]|\x1b[@-Z\\-_=>]/g;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** A terminal byte stream as plain text: escapes dropped, \r returns to column 0 (a redrawn line keeps its last text),
 *  backspace steps back, other controls dropped, trailing blanks trimmed, runs of blank lines folded to one. */
export function plainOutput(raw: string): string {
  const lines = raw.replace(ANSI, '').replace(/\r+\n/g, '\n').split('\n').map((line) => {
    const cells: string[] = [];
    let col = 0;
    for (const { segment } of graphemes.segment(line)) {
      if (segment === '\r') { col = 0; continue; }
      if (segment === '\b') { col = Math.max(0, col - 1); continue; }
      if (segment === '\t') { const next = (Math.floor(col / 8) + 1) * 8; while (col < next) cells[col++] = ' '; continue; }
      // eslint-disable-next-line no-control-regex
      if (/^[\u0000-\u001f\u007f]$/.test(segment)) continue;
      cells[col++] = segment;
    }
    return Array.from(cells, (cell) => cell ?? ' ').join('').replace(/\s+$/, '');
  });
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
}

/** The run's own output: the echoed command line is dropped, and — once the command ended — the last line too (a shell
 *  always ends on its next prompt). */
export function runOutput(plain: string, command: string, ended: boolean): string {
  const lines = plain.split('\n');
  const echo = lines.findIndex((line) => line.includes(command.trim()));
  if (echo >= 0 && echo < 3) lines.splice(0, echo + 1);
  if (ended && lines.length) lines.pop();
  return lines.join('\n').replace(/^\n+|\n+$/g, '');
}

/** Keep head and tail of a long text within `max` bytes (UTF-8); the middle becomes one «… N bytes cut …» line. */
export function capText(text: string, max: number): { readonly text: string; readonly cut: number } {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= max) return { text, cut: 0 };
  const buffer = Buffer.from(text, 'utf8');
  const head = Math.floor(max * 0.2);
  const tail = max - head;
  const cut = bytes - head - tail;
  return { text: `${buffer.subarray(0, head).toString('utf8')}\n… ${cut} bytes cut …\n${buffer.subarray(bytes - tail).toString('utf8')}`, cut };
}

const CURSOR = /^\[screen (\d+)x(\d+) cursor=\(row (\d+), col (\d+), visible (?:true|false)\)\]\n?/;
const BACK = /^\[screen (\d+)x(\d+) scrolled-back=(\d+)\]\n?/;

/** A `read` answer: its lines (header dropped, ANSI stripped), size and cursor. */
export function parseScreen(screen: string): { readonly lines: string[]; readonly rows: number; readonly cursor?: { readonly row: number; readonly col: number } } {
  const head = CURSOR.exec(screen);
  const body = screen.replace(CURSOR, '').replace(/^\[screen [^\]]*\]\n?/, '');
  const lines = body ? body.replace(ANSI, '').split('\n').map((line) => line.replace(/\s+$/, '')) : [];
  return { lines, rows: head ? Number(head[2]) : Math.max(1, lines.length), ...(head ? { cursor: { row: Number(head[3]), col: Number(head[4]) } } : {}) };
}

/** Screen + scrollback pages → the last `max` lines up to the cursor row. A page scrolled back by b shows rows
 *  -b … rows-1-b of the live screen's coordinates; the first page that names a row keeps it. */
export function joinHistory(live: string, pages: readonly string[], max: number): { readonly lines: string[]; readonly cursorAt: number } {
  const screen = parseScreen(live);
  const rows = new Map<number, string>();
  screen.lines.forEach((line, at) => rows.set(at, line));
  for (const page of pages) {
    const head = BACK.exec(page);
    if (!head) continue;
    const back = Number(head[3]);
    page.replace(BACK, '').replace(ANSI, '').split('\n').forEach((line, at) => { const row = at - back; if (row < 0 && !rows.has(row)) rows.set(row, line.replace(/\s+$/, '')); });
  }
  const last = screen.cursor?.row ?? Math.max(0, screen.lines.length - 1);
  const keys = [...rows.keys()].filter((row) => row <= last).sort((a, b) => a - b);
  const lines = keys.map((row) => rows.get(row)!);
  while (lines.length && !lines[0]!.trim()) lines.shift();
  const kept = lines.slice(-max);
  return { lines: kept, cursorAt: kept.length - 1 };
}

const widthSlice = (line: string, cols: number): string => {
  let out = '';
  let width = 0;
  for (const { segment } of graphemes.segment(line)) { const w = Math.max(0, Bun.stringWidth(segment)); if (width + w > cols) break; out += segment; width += w; }
  return out;
};

/**
 * The last command and its output on a shell screen: the current prompt is the cursor row up to the cursor (a shell
 * waiting for input keeps its cursor right after the prompt); the block starts at the nearest earlier row that begins with
 * the same prompt (or, after a `cd`, the same first word and prompt mark) and ends before the cursor row. None found =
 * the last `fallback` rows.
 */
export function lastCommandBlock(lines: readonly string[], cursorRow: number, cursorCol: number, fallback = 40): { readonly command?: string; readonly block: string[] } {
  const row = Math.max(0, Math.min(cursorRow, lines.length - 1));
  const prompt = widthSlice(lines[row] ?? '', cursorCol).replace(/\s+$/, '');
  const before = lines.slice(0, row);
  const found = (match: (line: string) => boolean): number => { for (let at = before.length - 1; at >= 0; at--) if (match(before[at]!)) return at; return -1; };
  let at = prompt ? found((line) => line.startsWith(prompt)) : -1;
  let skip = prompt.length;
  if (at < 0 && prompt) {
    const first = prompt.split(/\s+/)[0] ?? '';
    const mark = prompt.slice(-1);
    if (first && /[%$#>❯➜λ»]/.test(mark)) {
      at = found((line) => line.startsWith(first) && line.includes(`${mark} `));
      if (at >= 0) skip = before[at]!.indexOf(`${mark} `) + 2;
    }
  }
  if (at < 0) return { block: before.slice(-fallback).filter((line, index, all) => index > 0 || line.trim() || all.length === 1) };
  return { command: before[at]!.slice(skip).trim(), block: before.slice(at) };
}

/** Artifact file name: `<yyyymmdd-hhmmss>-<slug>.md` (local time). */
export function artifactName(now: number, title: string): string {
  const d = new Date(now);
  const two = (n: number): string => String(n).padStart(2, '0');
  const slug = title.normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 40) || 'capture';
  return `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}-${slug}.md`;
}

const LABEL: Readonly<Record<CaptureKind, string>> = { text: 'Report', selection: 'Selection', last: 'Last command', screen: 'Shell screen' };

/** The artifact's markdown: a title, where it came from, then the text (raw terminal text in a fence; eln's own text as is). */
export function artifactBody(input: { readonly what: CaptureKind; readonly title?: string; readonly text: string; readonly at: number; readonly cwd?: string; readonly command?: string }): string {
  const title = input.title?.trim() || LABEL[input.what];
  const meta = [`- From: side shell · ${LABEL[input.what].toLowerCase()} · ${new Date(input.at).toISOString()}`, ...(input.cwd ? [`- Folder: ${input.cwd}`] : []), ...(input.command ? [`- Command: \`${input.command.replace(/`/g, "'")}\``] : [])];
  const text = input.text.replace(/\s+$/, '');
  const fence = input.what === 'text' ? text : `\`\`\`text\n${text.replace(/```/g, "'''")}\n\`\`\``;
  return `# ${title}\n\n${meta.join('\n')}\n\n${fence}\n`;
}

// ── the server op ──────────────────────────────────────────────────────────────────────────────────────────────────

/** What the op needs from the els server (server.ts builds them from the core; tests inject fakes). The PR2 ports
 *  (MissionPorts) are optional — an action without its port answers «not available here». */
export interface SideShellPorts extends MissionPorts {
  readonly policy: SideShellPolicy;
  readonly now: () => number;
  /** Live listing rows (core.list). */
  readonly rows: () => readonly SideShellRow[];
  /** Start a side shell in `cwd` (SIDE_SHELL_WS · sideShellTitle(pair) · the person's shell); its pane id. */
  readonly create: (cwd: string, pair?: string) => Promise<string | undefined>;
  /** The door: classify (`classify`, else classifySideShellLine with the policy) → approval card when held (its title from
   *  the verdict's `title`, else «Run in the side shell») → audit → type `text` + Enter (bracketed paste). */
  readonly door: (input: { readonly text: string; readonly pane: string; readonly caller: SideShellCaller; readonly classify?: (line: string) => SideLineVerdict }) => Promise<ControlOutcome>;
  /** ctrl+c into the side shell (a fixed server-selected byte). */
  readonly interrupt: (pane: string) => Promise<ElsResult>;
  /** The plain screen (`read`: header with the cursor). */
  readonly screen: (pane: string) => Promise<string>;
  /** The screen scrolled back by `back` lines (header `scrolled-back=N`, ANSI). */
  readonly page: (pane: string, back: number) => Promise<string>;
  readonly onOutput: (pane: string, cb: (data: string) => void) => { dispose(): void } | undefined;
  /** The server's foreground probe ran (its start time) — the idle check's clock tick (no new polling). */
  readonly onProbe: (cb: (startedAt: number) => void) => { dispose(): void };
  /** The pane's foreground kind from the last probe ('shell' = waiting at its prompt), and when that probe started. */
  readonly foreground: (pane: string) => { readonly kind?: string; readonly probedAt: number };
  /** Write an artifact file; its absolute path. */
  readonly save: (name: string, body: string) => string;
  /** Attach the files into `pane`'s input line in ONE eln-input request (never Enter). */
  readonly attach: (pane: string, paths: readonly string[]) => Promise<ElnAttachResult>;
  /** Secrets out of captured text (src/debug/secret-redaction.ts). */
  readonly redact: (text: string) => string;
}

interface Capture { readonly pane: string; readonly command: string; startedAt: number; chunks: string[]; bytes: number; listener?: { dispose(): void } }
/** Per-shell memory: the running capture and the last finished eln run ⊕ (PR2) the mission, injected secrets, recording. */
export interface SideShellState extends MissionState { active?: Capture; last?: { readonly command: string; readonly output: string; readonly endedAt: number } }
/** One memory per side shell pane (a server holds one map). */
export type SideShellStates = Map<string, SideShellState>;
const stateFor = (states: SideShellStates, pane: string): SideShellState => { let state = states.get(pane); if (!state) { state = {}; states.set(pane, state); } return state; };

const answer = (exitCode: 0 | 1 | 2, body: Record<string, unknown>): ElsResult => ({ exitCode, message: JSON.stringify(body) });
/** The server's redactor ⊕ this shell's injected secrets (→ `[secret:NAME]`) — every text an answer or a file carries. */
const cleanFor = (ports: SideShellPorts, state: SideShellState) => (text: string): string => redactSecrets(ports.redact(text), state.secrets);
const fail = (exitCode: 1 | 2, message: string, extra: Record<string, unknown> = {}): ElsResult => answer(exitCode, { ok: false, message, ...extra });
const quote = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`;

async function ensurePane(ports: SideShellPorts, caller: SideShellCaller): Promise<SideShellRow | string> {
  const rows = ports.rows();
  const found = sideShellRow(rows, caller.pair);
  if (found) return found;
  if (sideShellRows(rows).length >= ports.policy.maxShells) return `too many side shells (${ports.policy.maxShells}) — close a tab or an idle shell first`;
  const made = await ports.create(caller.cwd || process.env.HOME || '/', caller.pair);
  if (!made) return 'could not start the side shell';
  await firstPrompt(ports, made);
  return sideShellRow(ports.rows(), caller.pair) ?? { pane: made, workspace: SIDE_SHELL_WS, title: sideShellTitle(caller.pair) };
}

/** A shell just made prints its prompt first: wait until its output went quiet for idle_ms (at most start_wait_ms), so the
 *  first typed line lands at the prompt, not above it (live 12-02 scene 1: «git status» echoed before the prompt). */
function firstPrompt(ports: SideShellPorts, pane: string): Promise<void> {
  return new Promise((resolve) => {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const done = (): void => { if (quiet) clearTimeout(quiet); clearTimeout(limit); out?.dispose(); resolve(); };
    const out = ports.onOutput(pane, () => { if (quiet) clearTimeout(quiet); quiet = setTimeout(done, ports.policy.idleMs); });
    const limit = setTimeout(done, ports.policy.startWaitMs);
    if (!out) { clearTimeout(limit); resolve(); }
  });
}

/** Wait until the command ended (output quiet ⊕ a fresh probe sees the shell) or `timeoutMs` — event-driven: PTY output
 *  and the server's own 1 s probe tick are the only clocks. */
function waitIdle(ports: SideShellPorts, pane: string, since: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let last = ports.now();
    let done = false;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const finish = (idle: boolean): void => {
      if (done) return;
      done = true;
      if (quiet) clearTimeout(quiet);
      clearTimeout(limit);
      out?.dispose();
      probe.dispose();
      resolve(idle);
    };
    const check = (): void => {
      if (done || ports.now() - last < ports.policy.idleMs) return;
      const fg = ports.foreground(pane);
      if (fg.probedAt < since + ports.policy.settleMs) return;   // a probe older than the typed line proves nothing
      if (fg.kind === undefined || fg.kind === 'shell') finish(true);
    };
    const out = ports.onOutput(pane, () => { last = ports.now(); if (quiet) clearTimeout(quiet); quiet = setTimeout(check, ports.policy.idleMs); });
    const probe = ports.onProbe(() => check());
    quiet = setTimeout(check, ports.policy.idleMs);
    const limit = setTimeout(() => finish(false), Math.max(1, timeoutMs));
  });
}

function settle(ports: SideShellPorts, state: SideShellState, capture: Capture, idle: boolean): Record<string, unknown> {
  const plain = runOutput(plainOutput(capture.chunks.join('')), capture.command, idle);
  const capped = capText(cleanFor(ports, state)(plain), ports.policy.outputMaxBytes);
  if (idle) {
    capture.listener?.dispose();
    if (state.active === capture) state.active = undefined;
    state.last = { command: capture.command, output: capped.text, endedAt: ports.now() };
  }
  return { ok: true, pane: capture.pane, command: capture.command, running: !idle, output: capped.text,
    ...(idle ? { ms: Math.max(0, ports.now() - capture.startedAt) } : {}), ...(capped.cut ? { cut: capped.cut } : {}) };
}

async function history(ports: SideShellPorts, pane: string, max: number): Promise<{ lines: string[]; cursorAt: number; cursorCol?: number }> {
  const live = await ports.screen(pane);
  const parsed = parseScreen(live);
  const pages: string[] = [];
  const want = Math.max(0, max - parsed.lines.length);
  // Pages of one screen height each, up to what was asked (bounded by read_max_lines); the emulator clamps at its history.
  for (let back = parsed.rows; want > 0 && back - parsed.rows < want && pages.length < 8; back += parsed.rows) {
    const page = await ports.page(pane, back);
    pages.push(page);
    const got = BACK.exec(page);
    if (!got || Number(got[3]) < back) break;                     // the emulator kept no more history
  }
  const joined = joinHistory(live, pages, max);
  return { ...joined, ...(parsed.cursor ? { cursorCol: parsed.cursor.col } : {}) };
}

/** Type one line into a side shell through the door and (unless `wait` is false) wait for it to end. `internal` = a line
 *  the server composed (mission cd · a secret's source line): it is not a mission command, so it neither counts against nor
 *  is held by the budget. A mission's lines are checked with its context (folder · saved scripts · read hosts · budget). */
async function typeLine(ports: SideShellPorts, shellState: SideShellState, shell: SideShellRow, text: string, caller: SideShellCaller, options: { readonly wait: boolean; readonly timeoutMs: number; readonly internal: boolean }): Promise<ElsResult> {
  const policy = ports.policy;
  const pane = shell.pane;
  if (!text.trim()) return fail(2, 'side shell run: a command is required');
  if (/[\n\r]/.test(text)) return fail(2, 'side shell run: one line at a time (join with && or write a script)');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(text)) return fail(2, 'side shell run: control characters are not typed (the door reads exactly what is typed)');
  if (shellState.active && shellState.active.pane !== pane) { shellState.active.listener?.dispose(); shellState.active = undefined; }   // that shell is gone
  const fg = ports.foreground(pane);
  if (shellState.active) {
    // A run nobody waited for (wait:false) that has since ended is settled now; one still running refuses the new line.
    const ended = (fg.kind === undefined || fg.kind === 'shell') && fg.probedAt >= shellState.active.startedAt + policy.settleMs;
    if (!ended) return fail(1, `the side shell is still running «${shellState.active.command}» — wait, read or stop first`, { running: true });
    settle(ports, shellState, shellState.active, true);
  }
  if (fg.kind !== undefined && fg.kind !== 'shell') return fail(1, `the side shell is busy (${fg.kind} in the foreground) — wait or stop first`, { running: true });
  const mission = shellState.mission;
  const ctx: SideLineContext = {
    readPostHosts: policy.readPostHosts,
    ...(mission ? { missionDir: mission.dir } : {}),
    ...(shell.cwd ? { cwd: shell.cwd } : {}),
    ...(ports.scriptsDir ? { script: (path: string) => savedScriptAt(ports.scriptsDir!, path) } : {}),
  };
  const hold = mission && !options.internal ? budgetHold(mission, policy.mission, text, ports.now()) : undefined;
  const classify = (line: string): SideLineVerdict => {
    const verdict = classifySideShellLine(line, policy.ask, ctx);
    return hold ? { dangerous: true, reason: verdict.dangerous ? `${hold} · ${verdict.reason}` : hold, title: hold } : verdict;
  };
  const capture: Capture = { pane, command: text.trim(), startedAt: ports.now(), chunks: [], bytes: 0 };
  // Keep the head of the stream until 4× the cap — then only the tail is kept (settle cuts the middle again).
  capture.listener = ports.onOutput(pane, (data) => {
    capture.chunks.push(data); capture.bytes += data.length;
    while (capture.bytes > policy.outputMaxBytes * 4 && capture.chunks.length > 2) { capture.bytes -= capture.chunks[1]!.length; capture.chunks.splice(1, 1); }
  });
  const outcome = await ports.door({ text, pane, caller, classify });
  if (!outcome.ok) { capture.listener?.dispose(); return fail(1, outcome.message, { code: outcome.code, reason: outcome.reason }); }
  if (outcome.exitCode !== 0) { capture.listener?.dispose(); return fail(1, outcome.message.replace(/^els input: /, '')); }
  if (mission && !options.internal && shellState.mission === mission) {
    mission.commands += 1;
    if (policy.mission.network.test(text)) mission.network += 1;
  }
  if (ports.scriptsDir) {
    for (const path of scriptRuns(text, shell.cwd, process.env.HOME ?? '/')) { const saved = savedScriptAt(ports.scriptsDir, path); if (saved) noteScriptUse(ports.scriptsDir, saved.name); }
  }
  // The line was typed only now (a held line waited for its card): the idle check counts probes from this moment.
  capture.startedAt = ports.now();
  shellState.active = capture;
  if (!options.wait) return answer(0, { ok: true, pane, ptyId: shell.ptyId, command: capture.command, running: true, danger: outcome.danger });
  const idle = await waitIdle(ports, pane, capture.startedAt, options.timeoutMs);
  return answer(0, { ...settle(ports, shellState, capture, idle), ptyId: shell.ptyId, danger: outcome.danger });
}

const MISSION_ACTIONS: readonly string[] = ['mission', 'need', 'secret', 'script', 'record', 'snapshot'];

/** The `side-shell` op. `state` is this server's memory (one side shell per server). */
export async function serveSideShell(ports: SideShellPorts, states: SideShellStates, request: Partial<SideShellRequest>, caller: SideShellCaller): Promise<ElsResult> {
  const action = request.action;
  if (!action || !(SIDE_SHELL_ACTIONS as readonly string[]).includes(action)) return fail(2, `side shell: action must be ${SIDE_SHELL_ACTIONS.join(' · ')}`);
  const policy = ports.policy;
  const timeout = (): number => Math.min(policy.waitMaxMs, typeof request.timeoutMs === 'number' && request.timeoutMs > 0 ? request.timeoutMs : policy.waitMaxMs);
  const rows = ports.rows();
  // A person names a tab: its own shell when it has one, else the shared shell (non-eln tabs · a tab never shown yet).
  const existing = sideShellRow(rows, caller.pair) ?? (caller.human && caller.pair && action !== 'ensure' ? sideShellRow(rows) : undefined);
  const state: SideShellState = existing ? stateFor(states, existing.pane) : {};
  if (action === 'capture' && (request.what === 'text' || request.what === 'selection' || (request.what === undefined && typeof request.text === 'string'))) {
    return capture(ports, state, request, caller, undefined);
  }
  if (action === 'status') {
    if (!existing) return answer(0, { ok: true, running: false, exists: false });
    const fg = ports.foreground(existing.pane);
    return answer(0, { ok: true, exists: true, pane: existing.pane, cwd: existing.cwd ?? '', foreground: fg.kind ?? 'unknown', busy: fg.kind !== undefined && fg.kind !== 'shell',
      ...(state.active ? { active: { command: state.active.command, startedAt: state.active.startedAt } } : {}),
      ...(state.last ? { last: { command: state.last.command, endedAt: state.last.endedAt } } : {}),
      ...(state.mission ? { mission: missionSummary(state.mission) } : {}) });
  }
  // PR2 actions: `need` and `script` work without a shell; `mission start` and `secret` make one like run; the rest need it.
  const creates = action === 'run' || action === 'ensure' || (action === 'cwd' && !!request.path) || (action === 'mission' && request.sub === 'start') || action === 'secret';
  const shellFree = action === 'need' || action === 'script';
  if (!existing && !creates && !shellFree) return fail(1, 'the side shell is not running — SideShell run starts it (or ctrl+b T in els)');
  const ensured = existing ?? (shellFree ? undefined : await ensurePane(ports, caller));
  if (typeof ensured === 'string') return fail(1, ensured);
  if (ensured && !existing) states.set(ensured.pane, {});
  const shellState = ensured ? (existing ? state : stateFor(states, ensured.pane)) : state;
  if (MISSION_ACTIONS.includes(action)) {
    return serveMissionAction({
      policy, ports, state: shellState, artifactName,
      ...(ensured ? { pane: ensured.pane } : {}), ...(caller.human ? {} : caller.pane ? { tab: caller.pane } : {}),
      type: async (text, internal) => {
        if (!ensured) return { ok: false, message: 'the side shell is not running' };
        const typed = await typeLine(ports, shellState, ensured, text, caller, { wait: true, timeoutMs: timeout(), internal });
        try { return JSON.parse(typed.message) as Record<string, unknown>; } catch { return { ok: false, message: typed.message }; }
      },
    }, request as unknown as MissionRequest);
  }
  if (!ensured) return fail(1, 'the side shell is not running');
  const pane = ensured.pane;
  const clean = cleanFor(ports, shellState);
  switch (action) {
    case 'ensure':
      return answer(0, { ok: true, pane, created: !existing, cwd: ensured.cwd ?? '' });
    case 'run':
    case 'cwd': {
      if (action === 'cwd' && !request.path) return answer(0, { ok: true, pane, cwd: ensured.cwd ?? '' });
      if (action === 'cwd' && (!request.path!.startsWith('/') || /[\n\r\u0000]/.test(request.path!))) return fail(2, 'side shell cwd: the folder must be an absolute path');
      const text = action === 'cwd' ? `cd -- ${quote(request.path!)}` : typeof request.text === 'string' ? request.text : '';
      return typeLine(ports, shellState, ensured, text, caller, { wait: request.wait !== false, timeoutMs: timeout(), internal: false });
    }
    case 'wait': {
      const active = shellState.active && shellState.active.pane === pane ? shellState.active : undefined;
      const idle = await waitIdle(ports, pane, active?.startedAt ?? ports.now() - policy.settleMs, timeout());
      if (active) return answer(0, { ...settle(ports, shellState, active, idle), ptyId: ensured.ptyId });
      const tail = await history(ports, pane, 40);
      return answer(0, { ok: true, pane, ptyId: ensured.ptyId, running: !idle, output: clean(tail.lines.join('\n')) });
    }
    case 'read': {
      const want = Math.max(1, Math.min(policy.readMaxLines, typeof request.lines === 'number' ? Math.floor(request.lines) : 60));
      const got = await history(ports, pane, want);
      const fg = ports.foreground(pane);
      return answer(0, { ok: true, pane, ptyId: ensured.ptyId, cwd: ensured.cwd ?? '', busy: fg.kind !== undefined && fg.kind !== 'shell', lines: got.lines.length, text: clean(got.lines.join('\n')) });
    }
    case 'stop': {
      const done = await ports.interrupt(pane);
      return done.exitCode === 0 ? answer(0, { ok: true, pane, sent: 'ctrl+c' }) : fail(1, done.message);
    }
    case 'capture':
      return capture(ports, shellState, request, caller, ensured);
    case 'diagnose': {
      // DESKTOP-PTY-INTEL-1 (로드맵 87행) — 오른쪽 셸에서 실패한 명령을 읽고 원인·다음 명령 한 줄씩. 화면에서 마지막
      // 명령 블록을 찾고(기존 lastCommandBlock) 진단은 순수 모듈(src/kit/pty-intel/diagnose.ts)이 한다. 실패면 증거
      // 산출(«녹화 → 증거»)을 capture 첨부로 남긴다 — record start|stop · capture attach 는 이 op 에 이미 있다.
      const got = await history(ports, pane, Math.min(policy.readMaxLines, 120));
      const block = lastCommandBlock(got.lines, got.cursorAt, got.cursorCol ?? 0);
      // The evidence is the command's own block (lastCommandBlock already ends it at the cursor row) — not the whole
      // screen, so an earlier command's trail cannot be mistaken for this failure's cause.
      const evidence = plainOutput(block.block.join('\n'));
      const diagnosis = diagnoseLastBlock({ command: block.command ?? '', output: evidence });
      if (!diagnosis) return answer(0, { ok: true, pane, found: false, message: 'the side shell shows no command block yet' });
      const cleaned = clean(diagnosis.evidence);
      if (diagnosis.ok) return answer(0, { ok: true, pane, found: true, last: true, command: clean(diagnosis.command), exit: 0, output: cleaned });
      const at = ports.now();
      let path: string | undefined;
      try {
        path = ports.save(artifactName(at, `diagnosis ${diagnosis.command}`), artifactBody({
          what: 'last', title: `Failed: ${diagnosis.command}`, text: cleaned, at, ...(ensured.cwd ? { cwd: ensured.cwd } : {}), command: clean(diagnosis.command),
        }));
      } catch { path = undefined; }
      const attach: string | undefined = request.attach === true ? (caller.human ? undefined : caller.pane) : undefined;
      if (attach && path) {
        const done = await ports.attach(attach, [path]);
        return answer(done.ok ? 0 : 1, { ok: true, pane, found: true, last: true, failed: true, command: clean(diagnosis.command), exit: 'non-zero',
          reason: diagnosis.reason, next: diagnosis.next, output: cleaned, ...(path ? { path } : {}), ...(done.ok ? {} : { attached: done }) });
      }
      return answer(0, { ok: true, pane, found: true, last: true, failed: true, command: clean(diagnosis.command), exit: 'non-zero',
        reason: diagnosis.reason, next: diagnosis.next, output: cleaned, ...(path ? { path } : {}) });
    }
  }
  return fail(2, 'side shell: unknown action');
}

async function capture(ports: SideShellPorts, state: SideShellState, request: Partial<SideShellRequest>, caller: SideShellCaller, shell: SideShellRow | undefined): Promise<ElsResult> {
  const what: CaptureKind = request.what && (CAPTURE_KINDS as readonly string[]).includes(request.what) ? request.what : 'text';
  let text = '';
  let command: string | undefined;
  if (what === 'text' || what === 'selection') {
    text = typeof request.text === 'string' ? request.text : '';
    if (!text.trim()) return fail(2, what === 'selection' ? 'nothing is selected in the side shell' : 'side shell capture: text is required');
  } else {
    if (!shell) return fail(1, 'the side shell is not running');
    const got = await history(ports, shell.pane, what === 'screen' ? ports.policy.readMaxLines : Math.min(ports.policy.readMaxLines, 200));
    if (what === 'screen') text = got.lines.join('\n');
    else {
      const block = lastCommandBlock(got.lines, got.cursorAt, got.cursorCol ?? 0);
      text = block.block.join('\n');
      command = block.command;
    }
    if (!text.trim()) return fail(1, 'the side shell shows nothing to capture yet');
  }
  const at = ports.now();
  const capped = capText(cleanFor(ports, state)(text), ports.policy.outputMaxBytes);
  // eslint-disable-next-line no-control-regex
  const title = typeof request.title === 'string' ? request.title.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 120) : '';
  let path: string;
  try { path = ports.save(artifactName(at, title || (command ?? what)), artifactBody({ what, title, text: capped.text, at, ...(shell?.cwd ? { cwd: shell.cwd } : {}), ...(command ? { command: cleanFor(ports, state)(command) } : {}) })); }
  catch (error) { return fail(1, `could not write the capture (${error instanceof Error ? error.message.slice(0, 80) : 'error'})`); }
  const body: Record<string, unknown> = { ok: true, path, what, bytes: Buffer.byteLength(capped.text, 'utf8'), ...(command ? { command } : {}), ...(state.last ? { lastRun: state.last.command } : {}) };
  if (request.attach !== true) return answer(0, body);
  // An eln attaches into its OWN input line (the next turn carries it); a person names the tab (the els owner view).
  const target = caller.human ? (typeof request.pane === 'string' && request.pane ? request.pane : undefined) : caller.pane;
  if (!target) return answer(0, { ...body, attached: { ok: false, reason: 'no-eln', message: 'No eln tab to attach to' } });
  const attached = await ports.attach(target, [path]);
  return answer(attached.ok ? 0 : 1, { ...body, ok: attached.ok, attached });
}
