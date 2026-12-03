import type { Command } from 'commander';
import { detectSeatTui } from '../seat/seat-boot-preamble.js';
import { seatOfFolder } from '../seat/seat-identity.js';
import { proxyAwareSender } from '../proxy/proxy-identity.js';
import { authorizeSeatControl, authorizeSeatProviderControl, type SeatControlMode } from '../seat/seat-control.js';
import { parseSessionProvider } from '../tui-client/session-provider.js';
import { listPtyManifestRows, stampPtyManifestSeat } from '../pty-shell/pty-manifest.js';
import { requestRemotePtyControl, PTY_CONTROL_STALE_MS, type PtyControlResult } from '../pty-shell/pty-control-ipc.js';
import { spawnSync } from 'node:child_process';

/** A live process's working folder (macOS/Linux lsof), or null. */
function processCwd(pid: number): string | null {
  const run = spawnSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8', timeout: 3_000 });
  const line = (run.stdout ?? '').split('\n').find(row => row.startsWith('n'));
  return line ? line.slice(1) : null;
}

type Candidate = { id: string; kind: string; seat?: string; alive: boolean; ownerPid?: number; sessionId?: string; workdir?: string };
export type SeatControlExpected = { id: string; ownerPid: number; sessionId: string; workdir: string };
interface SeatControlDeps {
  sender(): string | null;
  rows(): readonly Candidate[];
  send(id: string, action: 'seat-stop', payload: { mode: SeatControlMode; sender: string; expected?: SeatControlExpected }, options?: { timeoutMs: number }): Promise<PtyControlResult>;
  /** SEAT-CONTROL-REGISTRY-MISMATCH: the seat a live process runs in (from its working folder), or undefined. */
  seatOfPid?(pid: number): string | undefined;
  /** SEAT-IDENTITY-WITHOUT-SEAT-STATE: register the seat on a live seatless TUI row (compare-and-set) — true = written. */
  stampSeat?(id: string, seat: string): boolean;
}

/**
 * seat-stop 소유자 픽업 창 — RFC-pty-workspace «pending IPC 요청(30초 창)» 계약(PTY_CONTROL_STALE_MS)에서
 * stale 삭제 경합 여유 5s. 기본 2s 폴로는 부하·깊은 유휴 틱 지연만으로 살아있는 TUI 가 owner-unreachable 로
 * 오분류된다(출처: #133752 · 09:16 els update-all 4좌석).
 */
export const SEAT_STOP_OWNER_WINDOW_MS = PTY_CONTROL_STALE_MS - 5_000;  // 출처: #133752 — RFC pending 30s 창 − stale 삭제 경합 여유 5s

/** Same uid is a cooperative policy boundary, not proof of a seat identity. */
export async function runSeatControl(target: string, rawMode: string, deps: SeatControlDeps, expected?: SeatControlExpected): Promise<PtyControlResult> {
  if (rawMode !== 'quit' && rawMode !== 'migrate' && rawMode !== 'force') return { status: 'denied', reason: 'invalid-mode' };
  if (!/^[A-Z][A-Z0-9_-]{0,63}$/.test(target)) return { status: 'denied', reason: 'invalid-seat' };
  const sender = deps.sender();
  if (!sender) return { status: 'denied', reason: 'sender-unavailable' };
  if (!authorizeSeatControl({ sender, target, sameHost: true })) return { status: 'denied', reason: 'seat-control-not-authorized' };
  let matches = deps.rows().filter(row => row.kind === 'tui' && row.alive && row.seat === target);
  if (matches.length === 0 && deps.stampSeat) {
    // SEAT-IDENTITY-WITHOUT-SEAT-STATE (11-30 HAND-03·04·11·13·16): a TUI that booted with no seat-state folder registered no
    // seat, so seat control answered «seat-not-running» and the tab kept its old build. Its own folder names the seat (the
    // identity door, env-free): register that seat on its row, then the request reaches it like any seat.
    const seatless = deps.rows().filter(row => row.kind === 'tui' && row.alive && !row.seat && !!row.workdir && seatOfFolder(row.workdir) === target);
    if (seatless.length === 1 && deps.stampSeat(seatless[0]!.id, target)) matches = [{ ...seatless[0]!, seat: target }];
  }
  if (matches.length === 0) {
    // A live TUI with no seat on its row was started by a build older than seat control (#38714): it never registered a
    // seat and cannot act on seat-stop. Say so — «not running» sent OP looking for a process that was there (RES #100614).
    const old = deps.seatOfPid ? deps.rows().find(row => row.kind === 'tui' && row.alive && !row.seat && row.ownerPid !== undefined
      && deps.seatOfPid!(row.ownerPid) === target) : undefined;
    if (old) return { status: 'unknown-pty', reason: 'seat-build-predates-control', policy: `restart ${target}: its TUI (${old.id}, pid ${old.ownerPid}) runs a build from before seat control and cannot take ${rawMode}` };
    return { status: 'unknown-pty', reason: 'seat-not-running' };
  }
  if (matches.length !== 1) return { status: 'denied', reason: 'ambiguous-seat' };
  if (expected && (matches[0]!.id !== expected.id || matches[0]!.ownerPid !== expected.ownerPid
    || matches[0]!.sessionId !== expected.sessionId || matches[0]!.workdir !== expected.workdir))
    return { status: 'denied', reason: 'target-changed' };
  return deps.send(matches[0]!.id, 'seat-stop', { mode: rawMode, sender, ...(expected ? { expected } : {}) }, { timeoutMs: SEAT_STOP_OWNER_WINDOW_MS });
}

export function registerSeatControlCommand(command: Command): void {
  command.command('control <seat> <mode>').description('Request local seat migrate, quit, or force')
    .action(async (seat: string, mode: string) => {
      try {
        const result = await runSeatControl(seat.toUpperCase(), mode, {
          // CLAUDE-OP-PROXY-IDENTITY — the verified proxy session (ELANOUS_TRACK=CLAUDE-OP) acts as OP (audited · noticed).
          sender: proxyAwareSender('seat-control', `${seat.toUpperCase()} ${mode}`, () => detectSeatTui(process.cwd())?.seat ?? null),
          rows: listPtyManifestRows,
          send: (id, action, payload, options) => requestRemotePtyControl(id, action, payload, options),
          // Another process is judged by its folder alone (env-free) — this shell's ELANOUS_TRACK is not that process's seat.
          seatOfPid: (pid) => { const cwd = processCwd(pid); return cwd ? seatOfFolder(cwd) ?? undefined : undefined; },
          stampSeat: stampPtyManifestSeat,
        });
        if (result.status !== 'success') process.exitCode = 1;
        console.log(JSON.stringify(result));
      } catch (error) {
        process.exitCode = 1;
        console.error(`seat control failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
}

interface SeatProviderDeps {
  sender(): string | null;
  rows(): readonly Candidate[];
  send(id: string, action: 'seat-model', payload: { targetSeat: string; expectedSessionId: string; provider: string; model?: string }, options: { timeoutMs: number; requesterSeat: string }): Promise<PtyControlResult>;
}

/** Request a per-seat provider choice. The verified sender is stored in the IPC row, never copied into payload_json. */
export async function runSeatProvider(target: string, rawProvider: string, model: string | undefined, deps: SeatProviderDeps): Promise<PtyControlResult> {
  const seat = target.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_-]{0,63}$/.test(seat)) return { status: 'denied', reason: 'invalid-seat' };
  let selection: ReturnType<typeof parseSessionProvider>;
  try { selection = parseSessionProvider(rawProvider, model); }
  catch { return { status: 'denied', reason: 'invalid-provider-or-model' }; }
  const sender = deps.sender();
  if (!sender) return { status: 'denied', reason: 'sender-unavailable' };
  if (!authorizeSeatProviderControl({ sender, target: seat, sameHost: true })) return { status: 'denied', reason: 'seat-provider-control-not-authorized' };
  const matches = deps.rows().filter(row => row.kind === 'tui' && row.alive && row.seat === seat);
  if (matches.length === 0) return { status: 'unknown-pty', reason: 'seat-not-running' };
  if (matches.length !== 1) return { status: 'denied', reason: 'ambiguous-seat' };
  if (!matches[0]!.sessionId?.trim()) return { status: 'denied', reason: 'seat-session-unavailable' };
  return deps.send(matches[0]!.id, 'seat-model', {
    targetSeat: seat, expectedSessionId: matches[0]!.sessionId!, provider: selection.provider, ...(selection.model ? { model: selection.model } : {}),
  }, { timeoutMs: SEAT_STOP_OWNER_WINDOW_MS, requesterSeat: sender });
}

export interface SeatProviderBatchResult {
  readonly status: 'success' | 'partial' | 'denied';
  readonly reason?: string;
  readonly results: readonly { readonly seat: string; readonly result: PtyControlResult }[];
}

/** One Guardian invocation fans out to all currently live hand TUIs; each owner still authorizes the same sender identity. */
export async function runSeatProviderBatch(rawProvider: string, model: string | undefined, deps: SeatProviderDeps): Promise<SeatProviderBatchResult> {
  const sender = deps.sender();
  if (!sender) return { status: 'denied', reason: 'sender-unavailable', results: [] };
  if (!authorizeSeatProviderControl({ sender, target: 'HAND-BATCH', sameHost: true })) {
    return { status: 'denied', reason: 'seat-provider-control-not-authorized', results: [] };
  }
  const rows = deps.rows();
  const seats = [...new Set(rows.filter(row => row.kind === 'tui' && row.alive && row.seat?.startsWith('HAND-')).map(row => row.seat!))].sort();
  if (seats.length === 0) return { status: 'denied', reason: 'no-live-hands', results: [] };
  const snapshotDeps: SeatProviderDeps = { sender: () => sender, rows: () => rows, send: deps.send };
  const results = await Promise.all(seats.map(async seat => ({ seat, result: await runSeatProvider(seat, rawProvider, model, snapshotDeps) })));
  const succeeded = results.filter(item => item.result.status === 'success').length;
  return { status: succeeded === results.length ? 'success' : succeeded > 0 ? 'partial' : 'denied', results };
}

/** `--from` is intentionally absent; proxy-aware identity and the seat transport supply the sender. */
export function registerSeatProviderCommand(command: Command): void {
  command.command('provider <seat> <provider> [model]')
    .description('Select a live seat TUI provider/model for the next turn (no restart)')
    .action(async (seat: string, provider: string, model?: string) => {
      try {
        const target = seat.toUpperCase();
        const result = await runSeatProvider(target, provider, model, {
          sender: proxyAwareSender('seat-control', `provider ${target} ${provider}`, () => detectSeatTui(process.cwd())?.seat ?? null),
          rows: listPtyManifestRows,
          send: (id, action, payload, options) => requestRemotePtyControl(id, action, payload, options),
        });
        if (result.status !== 'success') process.exitCode = 1;
        console.log(JSON.stringify(result));
      } catch (error) {
        process.exitCode = 1;
        console.error(`seat provider failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  command.command('provider-all <provider> [model]')
    .description('Set provider/model on every live hand TUI; each tab applies on its next turn without restart')
    .action(async (provider: string, model?: string) => {
      try {
        const result = await runSeatProviderBatch(provider, model, {
          sender: proxyAwareSender('seat-control', `provider-all ${provider}`, () => detectSeatTui(process.cwd())?.seat ?? null),
          rows: listPtyManifestRows,
          send: (id, action, payload, options) => requestRemotePtyControl(id, action, payload, options),
        });
        if (result.status !== 'success') process.exitCode = 1;
        console.log(JSON.stringify(result));
      } catch (error) {
        process.exitCode = 1;
        console.error(`seat provider-all failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
}
