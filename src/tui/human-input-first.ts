// HUMAN-INPUT-FIRST (대표 P0 11-30 11:5x «이 입력기 턴 불편건은 크리티컬로») — a person's line beats machine work.
//
// S: the eln OP seat (a TUI whose turns are almost all automatic — mail · scheduled wakes · work pulls) held the CEO's
//    two lines (11:51:15 · 11:52:11) at the queue tail for minutes while seat mail steered into the same running turn,
//    and then lost them: the 11:54:22 loop hard-stall restarted the TUI in place (execve · same pid · `--resume`) and the
//    in-memory queue went with the old image. The next turn (11:55:43) opened on the replayed ✋ mail.
// C: SEAT-NOTICE-BOOT-RACE held a person's steer until the person's own first turn — but `personTurnStarted` resets on
//    every restart, and on an auto-driven seat the person rarely gets a turn of their own, so the guard never lifted.
// Q: when may a person's line wait, and how can it never disappear?
// A: ① the boot guard holds only inside the boot window (no own turn, no finished turn, < bootGuardSeconds after ready ·
//       human-input-first.yaml); after it a person's chat line steers the running auto turn like any person turn.
//    ② a queued person line survives an in-place restart: the queue's person rows are mirrored to a per-pid file
//       (execve keeps the pid) and re-queued at boot for the same session.
//    ③ Ctrl+Enter / Alt+Enter (legacy terminals: empty Enter) = «interrupt now»: the line ⊕ every queued person line
//       goes as ONE urgent steer — the model stream stops at once, finished tool results stay, the person's words are
//       the next model request.
//    ④ at a turn boundary a waiting person line opens the next turn before any mail · notice · wake, and every other
//       waiting person chat line goes with it (one turn).
//
// Three faces: observe = `tui.next person-queue-left {reason}` · `person-queue-restored` · `human-interrupt-steer` ·
//              judge = {@link bootGuardHolds} (facts only, no wall-clock guess inside a frame) ·
//              repair/handoff = steer now · restore after restart · interrupt key.

import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

const POLICY_FILE = join(import.meta.dir, 'human-input-first.yaml');

export interface HumanInputFirstPolicy { readonly bootGuardMs: number; readonly yieldAfterMs: number | null }

let cachedPolicy: HumanInputFirstPolicy | null = null;

/**
 * human-input-first.yaml (read once per process). An unreadable / malformed value → no boot hold (0): the failure side
 * is «the person's line steers», never «the person's line waits».
 */
export function readHumanInputFirstPolicy(path = POLICY_FILE): HumanInputFirstPolicy {
  if (path === POLICY_FILE && cachedPolicy) return cachedPolicy;
  let seconds = 0;
  let yieldSeconds: number | null = null;
  try {
    const raw = parseYaml(readFileSync(path, 'utf8')) as { bootGuardSeconds?: unknown; yieldAfterSeconds?: unknown } | null;
    const value = raw?.bootGuardSeconds;
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) seconds = value;
    const yieldValue = raw?.yieldAfterSeconds;
    if (typeof yieldValue === 'number' && Number.isFinite(yieldValue) && yieldValue > 0) yieldSeconds = yieldValue;
  } catch { /* fallback */ }
  // An unreadable yield value = no automatic yield (Ctrl+Enter still interrupts); never a guessed number.
  const policy = { bootGuardMs: seconds * 1000, yieldAfterMs: yieldSeconds === null ? null : yieldSeconds * 1000 };
  if (path === POLICY_FILE) cachedPolicy = policy;
  return policy;
}

export interface BootGuardFacts {
  readonly personTurnStarted: boolean;
  readonly turnCompletedSinceBoot: boolean;
  readonly readyAt: number;
  readonly now: number;
  readonly guardMs?: number;
}

/** True = a person's line typed now must NOT steer the running (auto) turn — only right after boot. */
export function bootGuardHolds(facts: BootGuardFacts): boolean {
  if (facts.personTurnStarted || facts.turnCompletedSinceBoot) return false;
  return facts.now - facts.readyAt < (facts.guardMs ?? readHumanInputFirstPolicy().bootGuardMs);
}

/**
 * PR-B ⑤ — a person's chat line has waited behind an AUTOMATIC turn for `yieldAfterMs` (not yet taken as an urgent
 * steer): the auto turn yields — the waiting lines go as one urgent steer, exactly like Ctrl+Enter. Person turns never
 * yield (their own follow-up lines already steer). Returns the waiting ids to send, or [] when nothing is due.
 */
export function personYieldDue(facts: {
  readonly autoTurnRunning: boolean;
  readonly waiting: readonly { readonly id: string; readonly enqueuedAt?: number }[];
  readonly urgentIds: ReadonlySet<string>;
  readonly now: number;
  readonly yieldAfterMs: number | null;
}): string[] {
  if (!facts.autoTurnRunning || facts.yieldAfterMs === null) return [];
  const yieldAfterMs = facts.yieldAfterMs;
  const pending = facts.waiting.filter((item) => !facts.urgentIds.has(item.id));
  const due = pending.some((item) => item.enqueuedAt !== undefined && facts.now - item.enqueuedAt >= yieldAfterMs);
  return due ? pending.map((item) => item.id) : [];
}

/** Seconds the oldest waiting person line has waited (floor) — the «Ns» mark. Null = none waiting / no clock. */
export function oldestWaitSeconds(waiting: readonly { readonly enqueuedAt?: number }[], now: number): number | null {
  const times = waiting.flatMap((item) => (item.enqueuedAt === undefined ? [] : [item.enqueuedAt]));
  if (times.length === 0) return null;
  return Math.max(0, Math.floor((now - Math.min(...times)) / 1000));
}

/**
 * Ctrl+Enter or Alt+Enter as the TUI decodes them with kitty CSI-u (`\x1b[13;5u` · `\x1b[13;3u`) or xterm
 * modifyOtherKeys (`\x1b[27;5;13~`). Legacy bytes cannot carry it: Ctrl+Enter is a bare CR (= Enter) and ESC CR is
 * decoded as Shift+Enter (newline) — those terminals use «empty Enter = push now» instead.
 */
export function isInterruptSubmitKey(key: { readonly name: string; readonly ctrl?: boolean; readonly alt?: boolean; readonly shift?: boolean; readonly meta?: boolean }): boolean {
  const name = key.name.toLowerCase();
  if (name !== 'enter' && name !== 'return') return false;
  if (key.shift) return false;
  return key.ctrl === true || key.alt === true || key.meta === true;
}

/** Why a person's row left the queue — one word for `person-queue-left {reason}`. */
export function personQueueLeftReason(item: { readonly status: string; readonly cancelReason?: string }): string {
  if (item.status === 'delivered') return 'sent';
  if (item.status === 'cancelled') return item.cancelReason ?? 'cancelled';
  return item.status;
}

/** One file per TUI process image chain: execve keeps the pid, a fresh launch never reads another's lines. */
export function personQueueFile(stateRoot: string, pid: number): string {
  return join(stateRoot, 'tui-person-queue', `${pid}.json`);
}

interface PersonQueueRecord { readonly sessionId: string; readonly texts: readonly string[] }

/** Mirror the queued person lines (empty → the file is removed). Fail-open: a write error never blocks input. */
export function writePersonQueue(path: string, sessionId: string, texts: readonly string[]): void {
  try {
    if (texts.length === 0) {
      if (existsSync(path)) unlinkSync(path);
      return;
    }
    mkdirSync(join(path, '..'), { recursive: true });
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ sessionId, texts } satisfies PersonQueueRecord)}\n`);
    renameSync(tmp, path);
  } catch { /* fail-open */ }
}

/** The lines a previous image of this process left queued for this session; the file is consumed. */
export function takePersonQueue(path: string, sessionId: string): string[] {
  try {
    if (!existsSync(path)) return [];
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<PersonQueueRecord>;
    unlinkSync(path);
    if (raw.sessionId !== sessionId || !Array.isArray(raw.texts)) return [];
    return raw.texts.filter((text): text is string => typeof text === 'string' && text.trim().length > 0);
  } catch { return []; }
}
