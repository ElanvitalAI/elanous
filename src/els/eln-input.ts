// ELN-INPUT-API (0.4.4 P0 · 대표 12-02 17:0x «eln input 에 API 나 기타 입력 방법이 있어야 첨부나 기타 행위를 쉘 작업대에서 전달할
// 수 있지 않나요? 멀티 파일 참조나 paste 등등») — the els server's half (내부 문서 `ELN-INPUT-API` §3).
// S: eln-attach typed «@path» into the eln input line with a bracketed paste — one path, no ack, at the mercy of whatever
//    the TUI shows (an approval panel, the person typing).
// C: a shell pipe, three files, a big paste or an image cannot go in that way, and a machine must never type over a person.
// Q: how does a door-judged caller hand the eln input line a structured request?
// A: the eln TUI listens on its own socket `<els>/eln-input/<pane>.sock` (src/tui/input-api); the server judges the caller at
//    its door, checks the socket (ours · 0600) and that the process listening on it is that pane's own process, forwards
//    one JSON line and returns the TUI's answer (applied · queued while the person types · refused). No socket (an older
//    eln, codex, claude): `attach` falls back to the «@path» paste, anything else answers `no-input-api`.
// 세 얼굴 — 관측: one debug line per forward (action · pane · answer code; text only as length) · 판단 근거: the server door ⊕
//    socket owner/mode ⊕ the listening peer's ancestry · 수복과 인계: stale socket → removed + fallback; peer mismatch → refused,
//    nothing sent; timeout → `timeout`, the TUI decides nothing twice (one id per request).

import { lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { isAbsolute, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { parse } from 'yaml';

export const ELN_INPUT_ACTIONS = ['attach', 'paste', 'draft', 'submit', 'state'] as const;
export type ElnInputAction = (typeof ELN_INPUT_ACTIONS)[number];

/** The wire request (server.ts ElsRequest). No `pane` = the caller's pair (a side shell's own eln tab). */
export interface ElnInputRequest {
  readonly op: 'eln-input';
  readonly action: ElnInputAction;
  readonly pane?: string;
  readonly paths?: readonly string[];
  readonly text?: string;
  readonly asFile?: boolean;
  readonly draft?: 'get' | 'set' | 'append';
  readonly source?: string;
}

export type ElnInputAnswer = { readonly ok: boolean; readonly id?: string; readonly code?: string; readonly message?: string; readonly fallback?: 'paste'; readonly [key: string]: unknown };

export const elnInputSocketPath = (elsDir: string, pane: string): string => join(elsDir, 'eln-input', `${pane}.sock`);

/** The els side's limits (graphs/policies/eln-input.yaml · attach_max_paths · text_max_bytes); a broken pack throws naming the field. */
export interface ElnInputLimits { readonly maxPaths: number; readonly maxTextBytes: number }
let limitsCache: ElnInputLimits | undefined;
export function loadElnInputLimits(path?: string): ElnInputLimits {
  if (!path && limitsCache) return limitsCache;
  const raw = parse(readFileSync(path ?? join(resolve(import.meta.dir, '../..'), 'graphs', 'policies', 'eln-input.yaml'), 'utf8')) as { eln_input?: Record<string, unknown> } | null;
  const field = (name: string): number => {
    const value = raw?.eln_input?.[name];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new Error(`eln-input policy: eln_input.${name} must be a positive integer`);
    return value;
  };
  const limits = { maxPaths: field('attach_max_paths'), maxTextBytes: field('text_max_bytes') };
  if (!path) limitsCache = limits;
  return limits;
}

export interface ElnInputPorts {
  readonly elsDir: string;
  /** The process listening on the pane's socket is that pane's own process (or a descendant of it). */
  readonly verifyPeer: (pane: string, peerPid: number | undefined) => Promise<boolean>;
  readonly peerPid: (socket: Socket) => number | undefined;
  /** The older path for a pane without the API: «@path» typed by the eln-attach door (never Enter). */
  readonly pasteAttach: (pane: string, path: string, source: string) => Promise<{ readonly ok: boolean; readonly message?: string }>;
  readonly log?: (event: string, data: Record<string, unknown>) => void;
  /** 출처: one local round trip; the TUI answers at once (it queues, it never waits for the person). */
  readonly timeoutMs?: number;
}

const refuse = (code: string, message: string): ElnInputAnswer => ({ ok: false, code, message });

/** Check the shape; the answer is the TUI request (spec §2) or a refusal. */
export function elnInputMessage(request: Partial<ElnInputRequest>, id: string, limits: ElnInputLimits = loadElnInputLimits()): Record<string, unknown> | ElnInputAnswer {
  const action = request.action;
  if (!action || !(ELN_INPUT_ACTIONS as readonly string[]).includes(action)) return refuse('bad-request', `eln input: action must be ${ELN_INPUT_ACTIONS.join(' · ')}`);
  const source = typeof request.source === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(request.source) ? request.source : 'els';
  if (action === 'attach') {
    const paths = Array.isArray(request.paths) ? request.paths.filter((one): one is string => typeof one === 'string') : [];
    if (!paths.length || paths.length !== request.paths!.length) return refuse('bad-request', 'eln input attach: paths are required');
    if (paths.length > limits.maxPaths) return refuse('bad-request', `eln input attach: at most ${limits.maxPaths} paths`);
    if (paths.some((one) => !isAbsolute(one) || one.length > 4096 || /[\u0000\n\r]/.test(one))) return refuse('bad-request', 'eln input attach: absolute paths only');
    return { v: 1, id, op: 'attach', paths, source };
  }
  if (action === 'paste') {
    if (typeof request.text !== 'string' || !request.text) return refuse('bad-request', 'eln input paste: text is required');
    if (Buffer.byteLength(request.text, 'utf8') > limits.maxTextBytes) return refuse('too-large', `eln input paste: more than ${limits.maxTextBytes} bytes — write a file and attach it`);
    return { v: 1, id, op: 'paste', text: request.text, ...(request.asFile === true ? { asFile: true } : {}), source };
  }
  if (action === 'draft') {
    const draft = request.draft ?? 'get';
    if (draft !== 'get' && draft !== 'set' && draft !== 'append') return refuse('bad-request', 'eln input draft: get · set · append');
    if (draft !== 'get' && typeof request.text !== 'string') return refuse('bad-request', `eln input draft ${draft}: text is required`);
    if (typeof request.text === 'string' && Buffer.byteLength(request.text, 'utf8') > limits.maxTextBytes) return refuse('too-large', `eln input draft: more than ${limits.maxTextBytes} bytes`);
    return { v: 1, id, op: 'draft', action: draft, ...(draft !== 'get' ? { text: request.text } : {}), source };
  }
  return { v: 1, id, op: action, source };
}

const isRefusal = (value: Record<string, unknown> | ElnInputAnswer): value is ElnInputAnswer => (value as ElnInputAnswer).ok === false;

/** Forward one door-judged request to the pane's eln TUI (or fall back). `pane` is already resolved and judged. */
export async function forwardElnInput(ports: ElnInputPorts, pane: string, request: Partial<ElnInputRequest>): Promise<ElnInputAnswer> {
  const id = `in-${randomBytes(6).toString('hex')}`;
  let limits: ElnInputLimits;
  try { limits = loadElnInputLimits(); } catch (error) { return refuse('policy', error instanceof Error ? error.message : String(error)); }
  const message = elnInputMessage(request, id, limits);
  if (isRefusal(message)) return message;
  const log = ports.log ?? (() => undefined);
  const path = elnInputSocketPath(ports.elsDir, pane);
  const fallback = async (why: string): Promise<ElnInputAnswer> => {
    if (message.op !== 'attach') return refuse('no-input-api', `this tab has no eln input API (${why})`);
    let done = 0; let last = '';
    for (const one of message.paths as string[]) { const got = await ports.pasteAttach(pane, one, String(message.source)); if (got.ok) done++; else last = got.message ?? 'refused'; }
    log('eln-input.fallback', { pane, action: 'attach', paths: (message.paths as string[]).length, attached: done, why });
    return done === (message.paths as string[]).length ? { ok: true, id, applied: true, fallback: 'paste', attached: done } : { ok: false, id, code: 'deliver-failed', message: last || 'not attached', fallback: 'paste', attached: done };
  };
  let stat: ReturnType<typeof lstatSync>;
  try { stat = lstatSync(path); } catch { return fallback('no socket'); }
  if (!stat.isSocket() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) return refuse('denied', 'the eln input socket is not this user\'s private socket');
  const answer = await new Promise<ElnInputAnswer | 'refused'>((resolve) => {
    let buffer = '';
    let settled = false;
    const socket = createConnection(path);
    const finish = (value: ElnInputAnswer | 'refused'): void => { if (settled) return; settled = true; clearTimeout(timer); socket.destroy(); resolve(value); };
    const timer = setTimeout(() => finish(refuse('timeout', 'the eln did not answer')), ports.timeoutMs ?? 5_000);
    socket.on('connect', () => {
      void ports.verifyPeer(pane, ports.peerPid(socket)).then((ok) => {
        if (!ok) { finish(refuse('peer-mismatch', 'the process on the eln input socket is not that tab')); return; }
        socket.write(`${JSON.stringify(message)}\n`);
      }, () => finish(refuse('peer-mismatch', 'cannot verify the eln input socket')));
    });
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const at = buffer.indexOf('\n');
      if (at < 0) return;
      try { const parsed = JSON.parse(buffer.slice(0, at)) as ElnInputAnswer; finish(parsed && typeof parsed === 'object' && typeof parsed.ok === 'boolean' ? parsed : refuse('bad-answer', 'malformed answer from the eln')); }
      catch { finish(refuse('bad-answer', 'malformed answer from the eln')); }
    });
    socket.on('error', (error: NodeJS.ErrnoException) => finish(error.code === 'ECONNREFUSED' || error.code === 'ENOENT' ? 'refused' : refuse('deliver-failed', error.message.slice(0, 120))));
    socket.on('close', () => finish(refuse('deliver-failed', 'the eln closed the input socket without an answer')));
  });
  if (answer === 'refused') {
    try { unlinkSync(path); } catch { /* already gone */ }                 // a socket nobody listens on = an eln that ended
    return fallback('stale socket');
  }
  log('eln-input.forward', { pane, action: message.op, ok: answer.ok, ...(answer.code ? { code: answer.code } : {}), ...(answer.queued ? { queued: true } : {}), ...(typeof message.text === 'string' ? { chars: message.text.length } : {}) });
  return answer;
}
