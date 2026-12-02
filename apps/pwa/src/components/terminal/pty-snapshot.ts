import type { DaemonTerminalSnapshotResult } from '@/lib/daemon-client';

// DESKTOP-SHELL-1 scene 7 — the PTY live view reads a live stream (bytes or screen diffs). A one-shot
// snapshot is only the first screen when the daemon has no stream (an older daemon) and is refreshed when
// the page becomes visible again. The 800ms polling loop (pty-live-poll) is gone.

/** 소유 프로세스 스냅샷 머리의 메타 줄 — `[screen 100x30 cursor=(row 29, col 0, visible true)]`. 화면 글자가 아니다. */
const SNAPSHOT_META_LINE = /^\[screen \d+x\d+ cursor=[^\]\n]*\]\r?\n/;

/** 스냅샷을 화면 교체 문자열로. 메타 줄을 떼고, 줄바꿈을 CRLF 로 바꾼다
 *  (LF 만 쓰면 줄 맨 앞으로 안 돌아가 줄마다 계단처럼 밀린다 · XtermView 재생과 같은 처리 · 2026-09-27 실물). */
export function ptySnapshotReplacement(screen: string): string {
  const body = screen.replace(SNAPSHOT_META_LINE, '').replace(/\r?\n/g, '\r\n');
  return `\x1b[H\x1b[2J${body}`;
}

export interface PtySnapshotOutcome {
  /** Replacement bytes for the screen, or null when there is nothing to draw. */
  readonly screen: string | null;
  readonly message: string | null;
  /** The PTY is gone or the read was denied — do not ask again. */
  readonly stopped: boolean;
}

export function ptySnapshotOutcome(result: DaemonTerminalSnapshotResult | null): PtySnapshotOutcome {
  if (result?.status === 'success' && typeof result.screen === 'string') return { screen: ptySnapshotReplacement(result.screen), message: null, stopped: false };
  if (result?.status === 'unknown-pty') return { screen: null, message: 'PTY 가 끝났습니다', stopped: true };
  if (result?.status === 'denied') return { screen: null, message: result.reason || '화면 조회가 거부되었습니다', stopped: true };
  if (result?.status === 'owner-unreachable') return { screen: null, message: result.reason || '소유 프로세스에 닿지 않습니다', stopped: false };
  return { screen: null, message: result?.reason || '화면 조회에 실패했습니다', stopped: false };
}
