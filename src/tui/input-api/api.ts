// ELN-INPUT-API — what a machine may put into this eln's input line, and when (내부 문서 `ELN-INPUT-API` §2).
// 대표 12-02 17:0x «eln input 에 API 나 기타 입력 방법이 있어야 첨부나 기타 행위를 쉘 작업대에서 전달할 수 있지 않나요? 멀티 파일 참조나 paste 등등»
//
// S: the side shell, the file explorer and `eln input` hand files and text to eln by typing «@path» as a bracketed paste.
// C: typing-as-a-person has no answer, no multi-file, no big text, and lands in the middle of what the person is typing.
// Q: how does a machine say what to put in, get an answer, and still let the person go first?
// A: one JSON request → one JSON answer (this module) over the pane socket (server.ts). attach · paste · draft · submit · state.
//    While the person typed within `typing_quiet_ms` or an approval / ask panel is open, requests wait in a FIFO queue
//    (at most `queue_max`) and are applied once quiet — one timer, armed only while something waits (no standing poll).
//    Everything the TUI owns (composer tokens, editor, status line, panels) comes in through ports, so this is testable
//    with fakes. Text bodies are never logged — length and sha256 only.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import type { ElnInputPolicy } from './policy.js';

export type ElnInputWaitReason = 'person-typing' | 'approval-panel';
export type ElnInputCode = 'bad-request' | 'not-found' | 'submit-disabled' | 'queue-full' | 'apply-failed';

/** What the TUI knows right now about the person and the screen. */
export interface ElnInputFacts {
  /** Epoch ms of the person's last physical key (0 = none yet). */
  readonly lastPersonKeyAt: number;
  readonly turnRunning: boolean;
  /** An approval or ask panel is open. */
  readonly panelOpen: boolean;
  /** Attachment chips currently in the input line. */
  readonly attachments: number;
}

/** The composer, as this API sees it. The real binding is composer-port.ts. */
export interface ElnInputPorts {
  /** Puts one attachment token for `path` at the cursor (image → image token, file / folder → file token); returns the token. */
  readonly insertAttachment: (path: string) => Promise<string>;
  /** Puts text at the cursor (no Enter). */
  readonly insertText: (text: string) => void;
  readonly getDraft: () => string;
  readonly setDraft: (text: string) => void;
  /** Sends the input line like the person's Enter; false = not delivered. */
  readonly submit: () => boolean;
  readonly facts: () => ElnInputFacts;
  readonly setStatus: (text: string) => void;
  readonly render: () => void;
}

export interface ElnInputTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface ElnInputApiDeps {
  readonly policy: ElnInputPolicy;
  readonly ports: ElnInputPorts;
  /** `<state root>/<paste_dir>/<pane>` — paste files land here (folder 0700 · files 0600). */
  readonly pasteDir: string;
  /** The person's `eln.inputApi.allowSubmit === true` (read per submit request · default false). */
  readonly allowSubmit: () => boolean | Promise<boolean>;
  readonly now?: () => number;
  readonly timers?: ElnInputTimers;
  /** Observation sink (the TUI binds `debug.log('tui.input-api', …)`). */
  readonly log?: (event: string, data: Record<string, unknown>) => void;
}

export interface ElnInputState {
  readonly typing: boolean;
  readonly turn: 'idle' | 'running';
  readonly approval: boolean;
  readonly draftChars: number;
  readonly attachments: number;
  readonly queued: number;
}

export type ElnInputAnswer =
  | { readonly ok: true; readonly id: string; readonly applied: true; readonly attachmentIds?: readonly string[] }
  | { readonly ok: true; readonly id: string; readonly queued: true; readonly position: number; readonly reason: ElnInputWaitReason }
  | { readonly ok: true; readonly id: string; readonly text: string }
  | { readonly ok: true; readonly id: string; readonly state: ElnInputState }
  | { readonly ok: false; readonly id: string; readonly code: ElnInputCode; readonly message: string };

export interface ElnInputApi {
  /** One request line (JSON) → one answer line (JSON, no newline). */
  handleLine(line: string): Promise<string>;
  handle(request: unknown): Promise<ElnInputAnswer>;
  /** Requests waiting for the person to go quiet. */
  queued(): number;
  dispose(): void;
}

type Action =
  | { readonly kind: 'attach'; readonly paths: readonly string[] }
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'draft-set'; readonly text: string }
  | { readonly kind: 'draft-append'; readonly text: string }
  | { readonly kind: 'submit' };

interface Waiting { readonly id: string; readonly source: string; reason: ElnInputWaitReason; readonly action: Action }

// Protocol shapes (not policy): an id is one short line of text, a source a short name shown in the status line.
const REQUEST_ID = /^[^\u0000-\u001f\u007f]{1,128}$/u;
const SOURCE_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;

const realTimers: ElnInputTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const pad = (value: number): string => String(value).padStart(2, '0');
/** «side-shell» → «side shell» for the status line. */
const sourceLabel = (source: string): string => source.replace(/[-_]+/g, ' ');

export function createElnInputApi(deps: ElnInputApiDeps): ElnInputApi {
  const { policy, ports } = deps;
  const now = deps.now ?? Date.now;
  const timers = deps.timers ?? realTimers;
  const log = deps.log ?? (() => {});
  const waiting: Waiting[] = [];
  let timer: unknown = null;
  let draining = false;
  let disposed = false;
  let chain: Promise<unknown> = Promise.resolve();

  /** Applies run one at a time, in the order they were started. */
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };

  const fail = (id: string, code: ElnInputCode, message: string): ElnInputAnswer => ({ ok: false, id, code, message });

  const waitReason = (): ElnInputWaitReason | null => {
    const facts = ports.facts();
    if (facts.panelOpen) return 'approval-panel';
    return now() - facts.lastPersonKeyAt < policy.typingQuietMs ? 'person-typing' : null;
  };

  const state = (): ElnInputState => {
    const facts = ports.facts();
    return {
      typing: now() - facts.lastPersonKeyAt < policy.typingQuietMs,
      turn: facts.turnRunning ? 'running' : 'idle',
      approval: facts.panelOpen,
      draftChars: ports.getDraft().length,
      attachments: facts.attachments,
      queued: waiting.length,
    };
  };

  const showQueued = (): void => {
    const head = waiting[0];
    if (!head) return;
    const why = head.reason === 'approval-panel' ? 'waiting for the open panel' : 'waiting while you type';
    ports.setStatus(`Queued from ${sourceLabel(head.source)}: ${waiting.length} · ${why}`);
    ports.render();
  };

  const writePasteFile = (text: string): string => {
    mkdirSync(deps.pasteDir, { recursive: true, mode: 0o700 });
    const at = new Date(now());
    const stamp = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`;
    for (let n = 1; ; n += 1) {
      const path = join(deps.pasteDir, `paste-${stamp}${n === 1 ? '' : `-${n}`}.txt`);
      try {
        writeFileSync(path, text, { mode: 0o600, flag: 'wx' });
        return path;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
  };

  const apply = async (action: Action, source: string): Promise<{ status: string; attachmentIds?: string[] }> => {
    const from = sourceLabel(source);
    switch (action.kind) {
      case 'attach': {
        const attachmentIds: string[] = [];
        for (const path of action.paths) attachmentIds.push(await ports.insertAttachment(path));
        const what = attachmentIds.length === 1 ? 'File attached' : `${attachmentIds.length} files attached`;
        return { status: `${what} from ${from} · Enter send`, attachmentIds };
      }
      case 'text':
        ports.insertText(action.text);
        return { status: `Pasted from ${from} · Enter send` };
      case 'draft-set':
        ports.setDraft(action.text);
        return { status: `Input replaced from ${from} · Enter send` };
      case 'draft-append':
        ports.setDraft(ports.getDraft() + action.text);
        return { status: `Added to input from ${from} · Enter send` };
      case 'submit':
        if (!ports.submit()) throw new Error('submit not delivered');
        return { status: `Sent from ${from}` };
    }
  };

  const arm = (): void => {
    if (disposed || timer !== null || waiting.length === 0) return;
    const reason = waitReason();
    const delay = reason === 'person-typing'
      ? Math.max(1, ports.facts().lastPersonKeyAt + policy.typingQuietMs - now())
      : reason === 'approval-panel' ? policy.typingQuietMs : 0;
    timer = timers.set(() => { timer = null; void drain(); }, delay);
  };

  const drain = async (): Promise<void> => {
    if (draining || disposed) return;
    draining = true;
    let last: string | null = null;
    try {
      while (waiting.length > 0 && !disposed) {
        const reason = waitReason();
        if (reason) {
          for (const item of waiting) item.reason = reason;
          break;
        }
        const item = waiting.shift()!;
        try {
          last = (await serial(() => apply(item.action, item.source))).status;
          log('applied', { id: item.id, kind: item.action.kind, fromQueue: true });
        } catch (error) {
          last = `Could not add from ${sourceLabel(item.source)} · see logs`;
          log('apply-failed', { id: item.id, kind: item.action.kind, error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (disposed) return;
      if (waiting.length > 0) showQueued();
      else if (last !== null) {
        ports.setStatus(last);
        ports.render();
      }
    } finally {
      draining = false;
    }
    arm();
  };

  const enqueueOrApply = async (id: string, source: string, action: Action): Promise<ElnInputAnswer> => {
    const reason = waitReason();
    // Anything already waiting goes first (FIFO); an apply in flight is ordered by `serial`.
    if (reason !== null || waiting.length > 0) {
      if (waiting.length >= policy.queueMax) {
        return fail(id, 'queue-full', `The input queue is full (${waiting.length} waiting); try again when the person is done typing.`);
      }
      const item: Waiting = { id, source, reason: reason ?? waiting[0]?.reason ?? 'person-typing', action };
      waiting.push(item);
      showQueued();
      arm();
      return { ok: true, id, queued: true, position: waiting.length, reason: item.reason };
    }
    try {
      const result = await serial(() => apply(action, source));
      ports.setStatus(result.status);
      ports.render();
      return result.attachmentIds ? { ok: true, id, applied: true, attachmentIds: result.attachmentIds } : { ok: true, id, applied: true };
    } catch (error) {
      log('apply-failed', { id, kind: action.kind, error: error instanceof Error ? error.message : String(error) });
      return fail(id, 'apply-failed', 'The input line could not take this request.');
    }
  };

  const allowSubmit = async (): Promise<boolean> => {
    try { return (await deps.allowSubmit()) === true; } catch { return false; }
  };

  const handle = async (request: unknown): Promise<ElnInputAnswer> => {
    if (!request || typeof request !== 'object' || Array.isArray(request)) return fail('', 'bad-request', 'The request must be a JSON object.');
    const req = request as Record<string, unknown>;
    const id = typeof req.id === 'string' && REQUEST_ID.test(req.id) ? req.id : '';
    if (req.v !== 1) return fail(id, 'bad-request', 'Unsupported protocol version (v must be 1).');
    if (!id) return fail('', 'bad-request', 'id must be a short single-line string.');
    if (req.source !== undefined && (typeof req.source !== 'string' || !SOURCE_NAME.test(req.source))) {
      return fail(id, 'bad-request', 'source must be a short name.');
    }
    const source = typeof req.source === 'string' ? req.source : 'input API';
    switch (req.op) {
      case 'state':
        return { ok: true, id, state: state() };
      case 'draft': {
        if (req.action === 'get') return { ok: true, id, text: ports.getDraft() };
        if (req.action !== 'set' && req.action !== 'append') return fail(id, 'bad-request', 'draft action must be get, set or append.');
        if (typeof req.text !== 'string') return fail(id, 'bad-request', 'draft text must be a string.');
        return enqueueOrApply(id, source, { kind: req.action === 'set' ? 'draft-set' : 'draft-append', text: req.text });
      }
      case 'attach': {
        const paths = req.paths;
        if (!Array.isArray(paths) || paths.length === 0 || !paths.every((path) => typeof path === 'string' && path.length > 0)) {
          return fail(id, 'bad-request', 'paths must be a non-empty list of absolute paths.');
        }
        for (const path of paths as string[]) {
          if (!isAbsolute(path) || !existsSync(path)) return fail(id, 'not-found', `Not found: ${basename(path) || path}`);
        }
        return enqueueOrApply(id, source, { kind: 'attach', paths: paths as string[] });
      }
      case 'paste': {
        if (typeof req.text !== 'string' || req.text.length === 0) return fail(id, 'bad-request', 'paste text must be a non-empty string.');
        if (req.asFile !== undefined && typeof req.asFile !== 'boolean') return fail(id, 'bad-request', 'asFile must be true or false.');
        if (req.asFile === true || Buffer.byteLength(req.text, 'utf8') > policy.pasteInlineMaxBytes) {
          let file: string;
          try { file = writePasteFile(req.text); } catch (error) {
            log('paste-file-failed', { id, error: error instanceof Error ? error.message : String(error) });
            return fail(id, 'apply-failed', 'The paste could not be written to a file.');
          }
          log('paste-file', { id, file: basename(file) });
          return enqueueOrApply(id, source, { kind: 'attach', paths: [file] });
        }
        return enqueueOrApply(id, source, { kind: 'text', text: req.text });
      }
      case 'submit':
        if (!(await allowSubmit())) {
          return fail(id, 'submit-disabled', 'Sending from the input API is off; the person can allow it with eln.inputApi.allowSubmit = true.');
        }
        return enqueueOrApply(id, source, { kind: 'submit' });
      default:
        return fail(id, 'bad-request', 'Unknown op (attach, paste, draft, submit or state).');
    }
  };

  const describe = (request: unknown): Record<string, unknown> => {
    const req = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    const facts: Record<string, unknown> = {
      id: typeof req.id === 'string' ? req.id.slice(0, 128) : undefined,
      op: typeof req.op === 'string' ? req.op.slice(0, 32) : undefined,
      source: typeof req.source === 'string' ? req.source.slice(0, 40) : undefined,
    };
    if (typeof req.action === 'string') facts.action = req.action.slice(0, 16);
    // Never the body: its length and fingerprint only.
    if (typeof req.text === 'string') Object.assign(facts, { chars: req.text.length, bytes: Buffer.byteLength(req.text, 'utf8'), sha256: sha256(req.text) });
    if (Array.isArray(req.paths)) facts.paths = req.paths.length;
    return facts;
  };

  return {
    async handleLine(line) {
      let request: unknown;
      try { request = JSON.parse(line); } catch {
        const answer = fail('', 'bad-request', 'The request must be one line of JSON.');
        log('answer', { ok: false, code: 'bad-request', bytes: Buffer.byteLength(line, 'utf8') });
        return JSON.stringify(answer);
      }
      const facts = describe(request);
      log('request', facts);
      const answer = await handle(request);
      log('answer', answer.ok
        ? { id: answer.id, op: facts.op, ok: true, ...('queued' in answer ? { queued: true, position: answer.position, reason: answer.reason } : {}), ...('applied' in answer ? { applied: true } : {}) }
        : { id: answer.id, op: facts.op, ok: false, code: answer.code });
      return JSON.stringify(answer);
    },
    handle,
    queued: () => waiting.length,
    dispose() {
      disposed = true;
      if (timer !== null) timers.clear(timer);
      timer = null;
      waiting.length = 0;
    },
  };
}
