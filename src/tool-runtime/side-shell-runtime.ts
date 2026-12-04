// ELS-SIDE-SHELL-PTY-LOOP (대표 12-02 16:1x «오른쪽 셸 = pty 인텔리전스를 실행하는 공간 · 결과물을 eln 창에 다시 넣는 선순환»)
// · SideShell — the eln tool that drives the els right panel's shell, the one the person sees beside the tab.
// Gate: ELANOUS_ELS_SOCKET (the els server this eln runs inside) — no socket, no tool.
// The boundary is the socket protocol, never a code import (src/els/boundary.test.ts direction 2): this file speaks the els
// wire itself — one optional `auth` line with this pane's own credential, then one `side-shell` request, one answer.
// The server (src/els/side-shell.ts) lets only an eln tab drive the shell, and every typed line walks the els control door
// (danger table ⊕ graphs/policies/els-side-shell.yaml → ONE approval card on the desktop/PWA Agents row or Telegram).
// Design: 내부 문서 `PTY-INTELLIGENCE`.
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import type { ToolRuntime, ToolRuntimeContext } from './types.js';

export const SIDE_SHELL_TOOL_NAME = 'SideShell';
// The wire contract of the els `side-shell` op (src/els/side-shell.ts SIDE_SHELL_ACTIONS) — written out, not imported.
export const SIDE_SHELL_TOOL_ACTIONS = ['run', 'read', 'wait', 'cwd', 'stop', 'status', 'capture', 'mission', 'need', 'secret', 'script', 'record', 'snapshot', 'diagnose'] as const;
type Action = (typeof SIDE_SHELL_TOOL_ACTIONS)[number];

export interface SideShellAnswer { readonly exitCode: number; readonly message: string }
export interface SideShellToolDeps {
  readonly socketPath: string;
  /** Test seam: one request → one answer (production = the els wire over `socketPath`). */
  readonly send?: (request: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal) => Promise<SideShellAnswer>;
  readonly env?: Record<string, string | undefined>;
  readonly signal?: AbortSignal;
}

const str = (value: unknown): string => typeof value === 'string' ? value : '';
const num = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : undefined;

/** The tool arguments → the wire request. The model never names a pane: an eln drives its own server's one side shell. */
export function sideShellRequest(args: unknown): Record<string, unknown> | string {
  const a = args && typeof args === 'object' ? args as Record<string, unknown> : {};
  const action = str(a.action) as Action;
  if (!(SIDE_SHELL_TOOL_ACTIONS as readonly string[]).includes(action)) return `SideShell: unknown action ${JSON.stringify(str(a.action))} — actions: ${SIDE_SHELL_TOOL_ACTIONS.join(' · ')}`;
  const what = str(a.what);
  const timeoutMs = num(a.timeout_ms);
  const lines = num(a.lines);
  const index = num(a.index);
  const steps = Array.isArray(a.steps) ? a.steps.filter((one): one is string => typeof one === 'string') : undefined;
  return {
    op: 'side-shell', action,
    // PR2 · the mission workbench (the server's side-mission.ts reads these names).
    ...(['mission', 'script', 'record'].includes(action) && str(a.sub) ? { sub: str(a.sub) } : {}),
    ...(action === 'mission' && str(a.goal) ? { goal: str(a.goal) } : {}),
    ...(action === 'mission' && steps ? { steps } : {}),
    ...(action === 'mission' && index !== undefined ? { index } : {}),
    ...(action === 'mission' && str(a.status) ? { status: str(a.status) } : {}),
    ...(action === 'mission' && str(a.note) ? { note: str(a.note) } : {}),
    ...(action === 'mission' && typeof a.summary === 'string' ? { summary: a.summary } : {}),
    ...(action === 'mission' && a.attach === false ? { attach: false } : {}),
    ...(action === 'need' && (str(a.command) || str(a.name)) ? { name: str(a.command) || str(a.name) } : {}),
    ...((action === 'secret' || action === 'script') && str(a.name) ? { name: str(a.name) } : {}),
    ...(action === 'secret' && str(a.env) ? { env: str(a.env) } : {}),
    ...(action === 'script' && typeof a.body === 'string' ? { body: a.body } : {}),
    ...(action === 'script' && str(a.description) ? { description: str(a.description) } : {}),
    ...(action === 'run' ? { text: str(a.command) || str(a.text) } : {}),
    ...(action === 'diagnose' && a.attach === true ? { attach: true } : {}),
    ...(action === 'capture' && str(a.text) ? { text: str(a.text) } : {}),
    ...(action === 'capture' && ['text', 'last', 'screen'].includes(what) ? { what } : {}),
    ...(action === 'capture' && str(a.title) ? { title: str(a.title) } : {}),
    ...(action === 'capture' && a.attach === true ? { attach: true } : {}),
    ...(action === 'cwd' && str(a.path) ? { path: str(a.path) } : {}),
    ...(action === 'run' && a.wait === false ? { wait: false } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(lines !== undefined ? { lines } : {}),
  };
}

/** How long this client waits: the server bounds every answer by the policy (a held line ≤ card_ttl_ms, then the run
 *  ≤ wait_max_ms) — read from the same YAML file (data, not code), a little longer here. */
export function sideShellTimeoutMs(action: string, policyPath = resolve(import.meta.dir, '../../graphs/policies/els-side-shell.yaml')): number {
  let card = 120_000;
  let wait = 25_000;
  let render = 20_000;
  let check = 8_000;
  try {
    if (existsSync(policyPath)) {
      const raw = parse(readFileSync(policyPath, 'utf8')) as { side_shell?: { card_ttl_ms?: unknown; wait_max_ms?: unknown }; record?: { render_wait_ms?: unknown }; need?: { check_timeout_ms?: unknown } } | null;
      if (typeof raw?.side_shell?.card_ttl_ms === 'number') card = raw.side_shell.card_ttl_ms;
      if (typeof raw?.side_shell?.wait_max_ms === 'number') wait = raw.side_shell.wait_max_ms;
      if (typeof raw?.record?.render_wait_ms === 'number') render = raw.record.render_wait_ms;
      if (typeof raw?.need?.check_timeout_ms === 'number') check = raw.need.check_timeout_ms;
    }
  } catch { /* the server answers a broken policy itself */ }
  // A line typed into the shell may wait for its card, then for the command (run · cwd · mission start · secret); a mission
  // end may stop a recording and render its mp4 too.
  if (action === 'run' || action === 'cwd' || action === 'secret') return card + wait + 15_000;
  if (action === 'mission') return card + wait + render + 15_000;
  if (action === 'wait') return wait + 15_000;
  if (action === 'record') return render + 15_000;
  if (action === 'need') return check + 15_000;
  return 30_000;
}

/** The pane credential els put in this pane's env (or the registered runtime's token file) — the server judges it. */
function authLine(socketPath: string, env: Record<string, string | undefined>): Record<string, unknown> | undefined {
  const token = env.ELANOUS_ELS_PANE_TOKEN?.trim() || undefined;
  let runtimeToken: string | undefined;
  const path = env.ELANOUS_ELS_RUNTIME_TOKEN_FILE || join(dirname(socketPath), 'runtime-token');
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (stat.isFile() && stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0 && stat.size <= 256) runtimeToken = readFileSync(fd, 'utf8').trim() || undefined;
  } catch { /* absent or unsafe = no runtime credential */ }
  finally { if (fd !== undefined) closeSync(fd); }
  return token || runtimeToken ? { op: 'auth', ...(token ? { token } : {}), ...(runtimeToken ? { runtimeToken } : {}), pid: process.pid } : undefined;
}

/** The els wire: [auth line → its ack] → the request line → one answer line. */
export function elsWire(socketPath: string, request: Record<string, unknown>, timeoutMs: number, env: Record<string, string | undefined> = process.env, signal?: AbortSignal): Promise<SideShellAnswer> {
  return new Promise((done) => {
    let settled = false;
    let buffer = '';
    const auth = authLine(socketPath, env);
    let awaitingAck = Boolean(auth);
    const socket = createConnection(socketPath);
    const finish = (answer: SideShellAnswer): void => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); socket.destroy(); done(answer); };
    const onAbort = (): void => finish({ exitCode: 1, message: JSON.stringify({ ok: false, message: 'stopped — the turn was cancelled (a held line stays unsent)' }) });
    const timer = setTimeout(() => finish({ exitCode: 1, message: JSON.stringify({ ok: false, message: `els did not answer within ${Math.round(timeoutMs / 1000)} s` }) }), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    socket.on('connect', () => { socket.write(`${JSON.stringify(auth ?? request)}\n`); });
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        let answer: SideShellAnswer;
        try { answer = JSON.parse(line) as SideShellAnswer; } catch { finish({ exitCode: 1, message: JSON.stringify({ ok: false, message: 'malformed answer from els' }) }); return; }
        if (awaitingAck) {
          awaitingAck = false;
          if (answer.exitCode !== 0) { finish(answer); return; }
          socket.write(`${JSON.stringify(request)}\n`);
          continue;
        }
        finish({ exitCode: typeof answer.exitCode === 'number' ? answer.exitCode : 1, message: typeof answer.message === 'string' ? answer.message : '' });
        return;
      }
    });
    socket.on('error', (error) => finish({ exitCode: 1, message: JSON.stringify({ ok: false, message: `els unreachable: ${error.message}` }) }));
    socket.on('close', () => finish({ exitCode: 1, message: JSON.stringify({ ok: false, message: 'els closed the connection without an answer' }) }));
  });
}

/** One call: the request over the socket; the server's JSON answer comes back as is (a broken answer is a clean failure). */
export async function runSideShell(args: unknown, deps: SideShellToolDeps): Promise<Record<string, unknown>> {
  const request = sideShellRequest(args);
  if (typeof request === 'string') return { tool: SIDE_SHELL_TOOL_NAME, ok: false, message: request };
  const action = String(request.action);
  const send = deps.send ?? ((req, timeoutMs, signal) => elsWire(deps.socketPath, req, timeoutMs, deps.env ?? process.env, signal));
  let answer: SideShellAnswer;
  try { answer = await send(request, sideShellTimeoutMs(action), deps.signal); }
  catch (error) { return { tool: SIDE_SHELL_TOOL_NAME, action, ok: false, message: error instanceof Error ? error.message : String(error) }; }
  try {
    const body = JSON.parse(answer.message) as unknown;
    if (body && typeof body === 'object' && !Array.isArray(body)) return { tool: SIDE_SHELL_TOOL_NAME, action, ...(body as Record<string, unknown>) };
  } catch { /* a plain-text refusal (a door denial) */ }
  return { tool: SIDE_SHELL_TOOL_NAME, action, ok: answer.exitCode === 0, message: answer.message.slice(0, 300) };
}

/** The socket gate — '' when this eln does not run inside an els pane. */
export function sideShellSocketPath(env: Record<string, string | undefined> = process.env): string {
  const socket = env.ELANOUS_ELS_SOCKET ?? '';
  return socket.trim() ? socket : '';
}

/** Daemon / REPL dispatch: gated on ELANOUS_ELS_SOCKET. */
export async function dispatchSideShell(args: unknown, signal?: AbortSignal): Promise<string> {
  const socketPath = sideShellSocketPath();
  if (!socketPath) return JSON.stringify({ tool: SIDE_SHELL_TOOL_NAME, ok: false, message: 'SideShell: ELANOUS_ELS_SOCKET is not set — the tool works only inside els.' });
  return JSON.stringify(await runSideShell(args, { socketPath, ...(signal ? { signal } : {}) }));
}

export function buildSideShellTool(): LLMToolSpec {
  return {
    name: SIDE_SHELL_TOOL_NAME,
    description:
      'Drive the shell in the els right side panel — a real terminal the person watches beside this tab (it keeps running when the panel is collapsed). '
      + 'Use it instead of a hidden shell when the person should see the work: commands are typed exactly as given and shown. '
      + 'Actions: run (type one command line + Enter, then wait for it to finish — answers the output; running:true means it is still going: call wait) · '
      + 'wait (≤25 s per call) · read (the last N lines of screen + scrollback — also what the person typed there) · cwd (no path: the folder; path: cd there) · '
      + 'stop (ctrl+c) · status · capture (write an artifact file: your own report, summary, table or patch in `text`, or what:"last" = the last command block, what:"screen" = the whole screen; '
      + 'attach:true puts the file into THIS eln tab\'s input line as @path, so the person\'s next turn carries it). '
      + 'Loop: run → read the output → interpret it (errors, tables, logs) → capture a report with attach:true. '
      + 'Use this tool whenever the person mentions the right/side shell or the panel (오른쪽 셸 · 사이드 셸 · 패널). '
      + 'When the person asks to attach, paste or put the result in (붙여줘 · 첨부해줘 · 넣어줘 · 붙여넣어줘), end with capture: '
      + 'your summary in `text` and attach:true — a summary written only in your reply is NOT attached. '
      + 'Each eln tab has its own side shell. A command\'s output can go straight into this tab: `<command> 2>&1 | eln input paste --as file` (files: `eln input attach <paths...>`). '
      + 'Dangerous lines (rm -rf, sudo, force push, package installs, writes to remotes, printing secrets, cloud deletes) are held for ONE approval card '
      + '(answered on the desktop/PWA Agents row or Telegram); unanswered = not sent. Never print secret values. '
      + 'When the person hands you a task to carry out (미션 · 점검해줘 · 알아서 · 설치해서 확인), start the mission right away and keep going to the end — '
      + 'installs and other risky lines already ask the person once through an approval card, so do not stop to ask again in chat. '
      + 'MISSIONS (a goal worked in this shell): mission sub:"start" (goal + steps — a work folder is made and the shell moves into it; the panel head shows the goal and the current step) → '
      + 'mission sub:"step" (index 1-based, status doing|done|blocked, note) as you go → need (command: is it on PATH? if not, an install plan — run ONE plan line; installing asks the person) → '
      + 'secret (name from the eln secret store → $ENV set in the shell, never shown; use it in a header, never echo it) → run/read to work and observe '
      + '(git clone --depth 1 into the mission folder; curl POST to api.firecrawl.dev / api.tavily.com is a read) → script sub:"save" (name, body, description) for anything you will repeat, '
      + 'script sub:"list" to reuse one (bash <path>) → record sub:"start"/"stop" (an asciicast, mp4 when ffmpeg is there) · snapshot (an SVG of the screen) → '
      + 'mission sub:"end" (summary) attaches the summary and the recording to this tab in one go. A mission has a budget (commands · minutes · network); past it the next line asks the person. '
      + 'diagnose: read the last command block on the screen — when it failed (command not found · permission · merge conflict · test failure …) it answers the reason and ONE next command to run; '
      + 'attach:true also writes the evidence (last block) as an artifact into the input line of this tab. Use it right after a run that failed.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: [...SIDE_SHELL_TOOL_ACTIONS], description: 'What to do' },
        command: { type: 'string', description: 'run: one command line (join steps with && or write a script file first) · need: the command name to look for' },
        wait: { type: 'boolean', description: 'run: false = return right after typing (then wait / read later). Default true' },
        timeout_ms: { type: 'number', description: 'run / wait: wait at most this long (capped at 25000)' },
        lines: { type: 'number', description: 'read: how many lines (default 60, at most 400)' },
        path: { type: 'string', description: 'cwd: absolute folder to cd into' },
        what: { type: 'string', enum: ['text', 'last', 'screen'], description: 'capture: text (default when `text` is given) · last · screen' },
        text: { type: 'string', description: 'capture: the markdown to save (your report, summary, table or patch)' },
        title: { type: 'string', description: 'capture: the artifact title (also its file name)' },
        attach: { type: 'boolean', description: 'capture: true = attach the file to this eln tab\'s input line (what «붙여줘 · 첨부 · attach» asks for). mission end: false = do not attach' },
        sub: { type: 'string', enum: ['start', 'step', 'end', 'save', 'list', 'stop'], description: 'mission: start · step · end — script: save · list — record: start · stop' },
        goal: { type: 'string', description: 'mission start: the goal in one line' },
        steps: { type: 'array', items: { type: 'string' }, description: 'mission start: the plan, one short line per step' },
        index: { type: 'number', description: 'mission step: which step (1-based)' },
        status: { type: 'string', enum: ['doing', 'done', 'blocked'], description: 'mission step: the step\'s status' },
        note: { type: 'string', description: 'mission step: a short note (why it is blocked)' },
        summary: { type: 'string', description: 'mission end: your markdown summary of the result (it goes into the attached summary file)' },
        name: { type: 'string', description: 'secret: the eln secret store name · script save: the script name (lowercase, digits, dashes)' },
        env: { type: 'string', description: 'secret: the variable to set (default: the name in UPPER_SNAKE)' },
        body: { type: 'string', description: 'script save: the script text' },
        description: { type: 'string', description: 'script save: one line saying what it does (the reuse list shows it)' },
      },
      required: ['action'],
    },
  };
}

/** ToolRuntime wrapper (DISPATCH-REGISTRY-ONE): the REPL and the daemon dispatch SideShell through the shared registry. */
export const sideShellRuntime: ToolRuntime<Record<string, unknown>, { output: string }> = {
  id: SIDE_SHELL_TOOL_NAME,
  spec: buildSideShellTool(),
  async run(req: Record<string, unknown>, ctx: ToolRuntimeContext): Promise<{ output: string }> {
    return { output: await dispatchSideShell(req, ctx?.signal) };
  },
};
