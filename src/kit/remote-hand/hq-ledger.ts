import { HQ_MAIL_REST } from './hq-mail-rest-contract.js';
// REMOTE-HAND-HQ-STATE (0.3.40 P0 · 11-30 06:1x live) — a remote hand's ledger tools run on HQ, never on its own host.
//
// S: a hand on another els host (src/kit/remote-hand) reaches HQ through its `.hq-bin/eln` ssh wrapper; #40911 made the idle
//    knock use it (ELANOUS_HQ_ELN).
// C: the in-process ledger tools (MsgList · MsgPost · MsgAck · HandRaise · Checklist* … — ALL_OPS_LEDGER_RUNTIMES) opened THIS
//    host's stores, and RunShell steers `eln msg list` / `release checklist …` to those same tools. Live 11-30: remote hands read
//    «0.3.40 board: 0 cells · mail 0» and stopped · HAND-93's alert ⊕ ✋ to OP (#13480 · #13481) sat in msb1's own mailbox.
// A: every ledger runtime is wrapped here once. A remote hand (ELANOUS_HQ_ELN in the operating universe) sends the call to HQ
//    through the wrapper — `<hq-bin>/eln work hq-tool <runtime> --args-b64 <json>` — where the SAME runtime runs under the seat
//    the wrapper fixed (src/kit/remote-hand/hq-tool-door.ts). HQ unreachable → the call fails (a read never reports «0»; a write
//    never lands on this host) ⊕ one `remote-hand.hq` observation line.
//
// 세 얼굴: 관측 = HQ 쪽 `ops-ledger call`(actor = the remote seat) ⊕ 이쪽 `remote-hand.hq forwarded|unreachable|refused` ·
//          판단 근거 = ELANOUS_HQ_ELN (the remote tab command sets it) ⊕ the operating universe · 수복과 인계 = HQ cut → refusal
//          with the reason; the hand stops on it and the pool's first-turn readback closes a hand that never reaches HQ.
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { ToolRunResult, ToolRuntime, ToolRuntimeContext } from '../../tool-runtime/types.js';

/** The HQ door's argv after the wrapper (`work` is one of the four words every remote wrapper already forwards). */
export const HQ_TOOL_DOOR: readonly string[] = ['work', 'hq-tool'];

/** Pseudo runtime the door also answers: the HQ working board's cells (tui/seat-work-pull checklistCells on HQ). */
export const HQ_WORK_CELLS = 'work-cells';

/** Read-only, computed account pacing from the HQ usage ledger. */
export const HQ_ACCOUNT_PACE = 'account-pace';

/** Read-only guardian snapshot from the HQ resource ledger. */
export const HQ_LLM_STATE = 'llm-state';

type HqSyncRun = (argv: readonly string[], timeoutMs: number) => { hostCached?: boolean; status: number | null; stdout: string; stderr: string };

/** Only a failed read or a transport without host caching needs the process memo. */
export function hqAccountPaceMemoMs(): number {
  const { liveHqGatePolicy } = require('../hq-query-gate/index.js') as typeof import('../hq-query-gate/index.js');
  return liveHqGatePolicy().hostReadSeconds * 1000;
}
const syncReadMemo = new WeakMap<HqSyncRun, Map<string, { at: number; ok: boolean; value: unknown }>>();

/** `clock` is read after the HQ call, so the window starts when the answer (or the failure) came back — a 20 s timeout still keeps
 *  its failure for the full window. A run that throws is a failure too. */
export function hqAccountPaceSync(hqEln: string, run: HqSyncRun = liveSyncRun, clock: () => number = Date.now): unknown {
  return hqReadSync(hqEln, HQ_ACCOUNT_PACE, 'HQ account pace unavailable', run, clock);
}

export function hqLlmStateSync(hqEln: string, run: HqSyncRun = liveSyncRun, clock: () => number = Date.now): unknown {
  return hqReadSync(hqEln, HQ_LLM_STATE, 'HQ guardian state unavailable', run, clock);
}

function hqReadSync(hqEln: string, runtime: string, unavailable: string, run: HqSyncRun, clock: () => number): unknown {
  let byRequest = syncReadMemo.get(run);
  if (!byRequest) { byRequest = new Map(); syncReadMemo.set(run, byRequest); }
  const key = JSON.stringify([hqEln, runtime]);
  const now = clock();
  const hit = byRequest.get(key);
  if (hit && now >= hit.at && now - hit.at < hqAccountPaceMemoMs()) {
    if (!hit.ok) throw new Error(unavailable);
    return hit.value;
  }
  let answer: ReturnType<typeof parseHqDoorAnswer> = null;
  let hostCached = false;
  try {
    const r = run(hqToolArgv(hqEln, runtime, {}), 20_000);
    hostCached = !!r.hostCached;
    answer = r.status === 0 ? parseHqDoorAnswer(r.stdout) : null;
  } catch { answer = null; }
  const doneAt = clock();
  if (!answer || !answer.ok) { byRequest.set(key, { at: doneAt, ok: false, value: undefined }); throw new Error(unavailable); }
  // A host snapshot may already be near expiry. Never extend its TTL by a second process-local window.
  if (!hostCached) byRequest.set(key, { at: doneAt, ok: true, value: answer.result });
  return answer.result;
}

/** REMOTE-SEAT-MAIL-HQ — pseudo runtimes for a remote seat TUI's mail: its inbox read (the local TUI's own read, on HQ) and
 *  one batch of receipt/ack writes. The door fixes the recipient to the wrapper's seat. */
export const HQ_SEAT_MAIL_READ = 'seat-mail-read';
export const HQ_SEAT_MAIL_RECEIPTS = 'seat-mail-receipts';

export interface RemoteHandEnv { readonly [key: string]: string | undefined }

/**
 * The HQ wrapper of a remote hand, or null. Null on HQ itself (the wrapper sets ELANOUS_REMOTE_HOST there), inside a call the
 * wrapper already forwarded (ELANOUS_HQ_FORWARDED), and in an isolated universe (an explicit test/config root keeps its own
 * stores — the remote env must never pull a test run onto the operating HQ ledger).
 */
export function remoteHandHqEln(env: RemoteHandEnv = process.env, operatingUniverse: () => boolean = liveOperatingUniverse): string | null {
  const hq = env.ELANOUS_HQ_ELN?.trim();
  if (!hq) return null;
  if (env.ELANOUS_REMOTE_HOST?.trim() || env.ELANOUS_HQ_FORWARDED === '1') return null;
  try { if (!operatingUniverse()) return null; } catch { return null; }
  return hq;
}

function liveOperatingUniverse(): boolean {
  const { effectiveInstanceRoot, prodInstanceRoot } = require('../../instance/resolve.js') as typeof import('../../instance/resolve.js');
  return effectiveInstanceRoot() === prodInstanceRoot();
}

/** `notStarted` = the wrapper never ran (spawn error) — nothing can have reached HQ. */
export type HqDoorRun = (argv: readonly string[], timeoutMs: number, signal?: AbortSignal) => Promise<{ status: number | null; stdout: string; stderr: string; notStarted?: boolean }>;

const liveDoorRun: HqDoorRun = (argv, timeoutMs, signal) => new Promise((resolve) => {
  const child = spawn(argv[0]!, argv.slice(1), { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ELANOUS_HQ_FORWARDED: '1' } });
  let stdout = ''; let stderr = ''; let done = false;
  const finish = (status: number | null, extra = '', notStarted = false): void => {
    if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort);
    resolve({ status, stdout, stderr: stderr + extra, ...(notStarted ? { notStarted } : {}) });
  };
  const onAbort = (): void => { try { child.kill('SIGTERM'); } catch { /* gone */ } finish(null, ' · cancelled'); };
  const timer = setTimeout(() => { try { child.kill('SIGTERM'); } catch { /* gone */ } finish(null, ` · no answer in ${Math.round(timeoutMs / 1000)} s`); }, timeoutMs);
  (timer as { unref?: () => void }).unref?.();
  signal?.addEventListener('abort', onAbort, { once: true });
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
  child.once('error', (error) => finish(null, ` · ${error.message}`, child.pid === undefined));
  child.once('close', (code) => finish(code));
});

/** The door's answer: `{"ok":true,"result":…}` (the tool's own result) or `{"ok":false,"error":"…"}` (the tool threw / the door refused). */
export type HqDoorAnswer = { ok: true; result: unknown } | { ok: false; error: string };

/** The answer frame: one stdout line that starts with this mark (boot noise or a stray JSON line is never an answer). */
export const HQ_ANSWER_MARK = 'ELN-HQ-ANSWER ';

/** The door's one answer line (pure). */
export function formatHqDoorAnswer(answer: HqDoorAnswer): string {
  return `${HQ_ANSWER_MARK}${JSON.stringify(answer)}\n`;
}

/** Ledger reads — every other ledger runtime writes (a lost answer is «indeterminate», and it carries a request id). */
export const HQ_READ_RUNTIMES: ReadonlySet<string> = new Set(['msg_list', 'checklist_list', 'msg_inbox', HQ_WORK_CELLS, HQ_SEAT_MAIL_READ, HQ_ACCOUNT_PACE, HQ_LLM_STATE]);
export const isHqWrite = (runtimeId: string): boolean => !HQ_READ_RUNTIMES.has(runtimeId);

/** The argv one forwarded call runs (pure). Args travel base64 so no shell layer (local · ssh · HQ login shell) re-reads them. */
export function hqToolArgv(hqEln: string, runtimeId: string, args: unknown, ctx: Pick<ToolRuntimeContext, 'surface'> = { surface: 'tui' }, requestId?: string): string[] {
  const b64 = Buffer.from(JSON.stringify(args ?? {}), 'utf8').toString('base64');
  return [hqEln, ...HQ_TOOL_DOOR, runtimeId, '--args-b64', b64, '--surface', String(ctx.surface), ...(requestId ? ['--request-id', requestId] : [])];
}

/** The framed answer line of the door's stdout, or null (pure). */
export function parseHqDoorAnswer(stdout: string): HqDoorAnswer | null {
  const lines = stdout.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.startsWith(HQ_ANSWER_MARK)) continue;
    try {
      const v = JSON.parse(line.slice(HQ_ANSWER_MARK.length)) as { ok?: unknown; result?: unknown; error?: unknown };
      if (v.ok === true && 'result' in v) return { ok: true, result: v.result };
      if (v.ok === false && typeof v.error === 'string') return { ok: false, error: v.error };
    } catch { /* a damaged frame is no answer */ }
    return null;
  }
  return null;
}

/** The refusal a remote hand reads when HQ was not reached — names the seat's stores so the hand never reads it as «0». */
export class HqLedgerUnreachable extends Error {
  constructor(runtimeId: string, detail: string) {
    super(`HQ 원장 연결 실패 (${runtimeId}) — 이 호스트의 우편·판에는 읽지도 쓰지도 않았다 (원격 손의 원장 = HQ 하나): ${detail}`);
    this.name = 'HqLedgerUnreachable';
  }
}

/** A write whose answer was lost after the call left this host — it may have landed on HQ. Same args again = HQ's first result. */
export class HqLedgerIndeterminate extends Error {
  constructor(runtimeId: string, readonly requestId: string, detail: string) {
    super(`HQ 쓰기 결과 미확정 (${runtimeId} · 요청 ${requestId}) — HQ 에서 됐을 수 있다. 같은 인자로 다시 부르면 HQ 가 첫 결과를 돌려준다(중복 쓰기 없음) · 또는 MsgList/ChecklistList 로 먼저 확인: ${detail}`);
    this.name = 'HqLedgerIndeterminate';
  }
}

/** ssh never connected (the wrapper's ssh exit 255 with a connect-phase line) — the call cannot have reached HQ. */
function neverReachedHq(r: { status: number | null; stderr: string; notStarted?: boolean }): boolean {
  if (r.notStarted) return true;
  return r.status === 255 && /connect to host|Could not resolve hostname|Connection refused|No route to host|Network is unreachable|Permission denied \(/i.test(r.stderr);
}

/** Request ids of writes whose answer was lost, by tool ⊕ args — the model's retry with the same args reuses the id. */
const lostWrites = new Map<string, { id: string; at: number }>();
function writeRequestId(key: string, now: number, mint: () => string): string {
  // Source: a retry of a lost write comes within the same turn or the next few (minutes) — 15 min keeps it, a day-old one is a new write.
  for (const [k, v] of lostWrites) if (now - v.at > 15 * 60_000) lostWrites.delete(k);
  return lostWrites.get(key)?.id ?? mint();
}

/** Milliseconds a forwarded call may take: MsgAsk waits up to 300 s for its reply on HQ; every other call is one ledger op. */
export function hqCallTimeoutMs(runtimeId: string, args: unknown): number {
  if (runtimeId === 'msg_ask') {
    const raw = (args as { waitSeconds?: unknown } | null)?.waitSeconds;
    // Source: msg-ask.ts waitSeconds (0–300 clamped · default 60) ⊕ the same 60 s one-op margin as below.
    const wait = typeof raw === 'number' && Number.isFinite(raw) ? Math.min(300, Math.max(0, raw)) : 60;
    return (wait + 60) * 1000;
  }
  // Source: one ledger op on HQ (eln start 1–2 s under HQ load ⊕ the ssh hop, ConnectTimeout 8 s in the wrapper) — 60 s bounds both with room.
  return 60_000;
}

export interface HqLedgerDeps {
  readonly run?: HqDoorRun;
  readonly log?: (event: string, data: Record<string, unknown>) => void;
  /** Request id minting (default randomUUID). */
  readonly mintId?: () => string;
  readonly now?: () => number;
}

function liveLog(event: string, data: Record<string, unknown>): void {
  try { (require('../../debug/log.js') as typeof import('../../debug/log.js')).debug.log('remote-hand.hq', event, data); } catch { /* observation is fail-soft */ }
}

/**
 * One ledger call on HQ through the wrapper. Success = exit 0 ⊕ a framed answer (both). A framed refusal (exit 2) or a tool
 * error → `HQ: <error>`. No framed answer: never reached HQ → HqLedgerUnreachable · a write that may have run → HqLedgerIndeterminate
 * (its request id is kept: the same write again returns HQ's first result) · a read → HqLedgerUnreachable.
 */
export async function callHqTool(hqEln: string, runtimeId: string, args: unknown, ctx: Pick<ToolRuntimeContext, 'surface' | 'signal'> = { surface: 'tui' }, deps: HqLedgerDeps = {}): Promise<unknown> {
  const log = deps.log ?? liveLog;
  const now = deps.now ?? Date.now;
  const started = now();
  const op = (args as { op?: string } | null)?.op;
  const write = runtimeId === HQ_MAIL_REST ? op === 'sweep' || op === 'reset-done' || op === 'bus-ack' : isHqWrite(runtimeId);
  const key = `${runtimeId}:${JSON.stringify(args ?? {})}`;
  const requestId = write ? writeRequestId(key, started, deps.mintId ?? randomUUID) : undefined;
  const r = await (deps.run ?? liveDoorRun)(hqToolArgv(hqEln, runtimeId, args, ctx, requestId), hqCallTimeoutMs(runtimeId, args), ctx.signal);
  const answer = parseHqDoorAnswer(r.stdout);
  const detail = `exit ${r.status ?? 'none'}: ${(r.stderr || r.stdout).trim().slice(-160) || 'no answer'}`;
  if (answer !== null && (r.status === 0 || (r.status === 2 && !answer.ok))) {
    lostWrites.delete(key);
    log('forwarded', { tool: runtimeId, ms: now() - started, ok: answer.ok, ...(requestId ? { requestId } : {}) });
    if (!answer.ok) throw new Error(`HQ: ${answer.error}`);
    return answer.result;
  }
  if (write && requestId && !neverReachedHq(r)) {
    lostWrites.set(key, { id: requestId, at: started });
    log('indeterminate', { tool: runtimeId, ms: now() - started, requestId, detail });
    throw new HqLedgerIndeterminate(runtimeId, requestId, detail);
  }
  log('unreachable', { tool: runtimeId, ms: now() - started, detail });
  throw new HqLedgerUnreachable(runtimeId, detail);
}

/** A ledger runtime that a remote hand runs on HQ. `localRun` = the unwrapped runtime (the HQ door runs it). */
export type HqBackedRuntime<Req, Out extends ToolRunResult> = ToolRuntime<Req, Out> & { readonly localRun: ToolRuntime<Req, Out>['run'] };

export interface HqBackedDeps extends HqLedgerDeps {
  /** The remote hand's wrapper or null (default remoteHandHqEln over process.env). */
  readonly hqEln?: () => string | null;
  /** This process's seat (default ELANOUS_TRACK) — an MCP call forwards only for the seat the wrapper is fixed to. */
  readonly seat?: () => string | undefined;
}

/**
 * Wrap one ledger runtime: not a remote hand → the runtime unchanged · a remote hand → the call runs on HQ. An MCP call carries
 * its host-authenticated seat; it forwards only when that seat is this hand's own (the wrapper fixes the seat on HQ).
 */
export function hqBackedRuntime<Req, Out extends ToolRunResult>(rt: ToolRuntime<Req, Out>, deps: HqBackedDeps = {}): HqBackedRuntime<Req, Out> {
  const localRun = rt.run.bind(rt);
  return {
    ...rt,
    localRun,
    async run(req, ctx) {
      const hq = (deps.hqEln ?? (() => remoteHandHqEln()))();
      if (!hq) return localRun(req, ctx);
      if (ctx.surface === 'mcp') {
        const own = (deps.seat ?? (() => process.env.ELANOUS_TRACK))()?.trim().toUpperCase();
        if (!own || ctx.authenticatedSeat?.trim().toUpperCase() !== own) {
          (deps.log ?? liveLog)('refused', { tool: rt.id, reason: 'mcp-seat-mismatch' });
          throw new Error(`${rt.id}: a remote hand forwards MCP ledger calls only for its own seat (${own ?? 'none'}) — this host keeps no ledger`);
        }
      }
      return await callHqTool(hq, rt.id, req, ctx, deps) as Out;
    },
  };
}

/** HQ working-board cells for a remote hand (sync — goal-drive · hand-block-pull read it) · null = HQ did not answer. */
export function hqWorkCellsSync(hqEln: string, run: (argv: readonly string[], timeoutMs: number) => { status: number | null; stdout: string; stderr: string } = liveSyncRun): unknown[] | null {
  // Source: one board read on HQ ⊕ the ssh hop (0.64 s measured 11-30 under HQ load ~100) — 20 s keeps a stuck hop from holding the TUI longer.
  const r = run(hqToolArgv(hqEln, HQ_WORK_CELLS, {}), 20_000);
  const answer = r.status === 0 ? parseHqDoorAnswer(r.stdout) : null;
  if (answer === null || !answer.ok || !Array.isArray(answer.result)) {
    liveLog(answer === null ? 'unreachable' : 'refused', { tool: HQ_WORK_CELLS, detail: answer === null ? `exit ${r.status ?? 'none'}: ${(r.stderr || r.stdout).trim().slice(-160)}` : answer.ok ? 'not a list' : answer.error });
    return null;
  }
  return answer.result;
}

const liveSyncRun: HqSyncRun = (argv, timeoutMs) => {
  const r = spawnSync(argv[0]!, argv.slice(1), { encoding: 'utf8', timeout: timeoutMs, env: { ...process.env, ELANOUS_HQ_FORWARDED: '1' } });
  // During rolling upgrades old seat wrappers still need the local memo.
  let hostCached = false;
  try { hostCached = readFileSync(argv[0]!, 'utf8').includes('# HQ-HOST-SNAPSHOTS'); } catch { /* legacy transport */ }
  return { hostCached, status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') };
};
