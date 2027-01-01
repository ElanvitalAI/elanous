import computerUsePolicy from '../../../graphs/policies/computer-use.yaml';

export type MacRun = (file: string, args: string[]) => { status: number | null; stdout: string };

export interface MacWatch {
  clipboardHash(): string;
  personActive(): boolean;
  hostSends(): number;
  /** The app in front, or null when it cannot be read. */
  front(): string | null;
}

const VIRTUAL_PC_PATTERN =
  /(?:^|\b)(?:on|in|using|via)?\s*(?:the\s+)?(?:virtual\s*pc|virtual\s*machine|windows\s*vm|parallels)(?:\b|$)|가상\s*(?:pc|피씨|머신|윈도우)|패러렐즈/i;

const LEADING_VIRTUAL_PC =
  /^\s*(?:on|in|using|via)\s+(?:the\s+)?(?:virtual\s*pc|virtual\s*machine|windows\s*vm|parallels)\s*[,:-]?\s*/i;

const INLINE_VIRTUAL_PC =
  /\s*(?:on|in|using|via)\s+(?:the\s+)?(?:virtual\s*pc|virtual\s*machine|windows\s*vm|parallels)\s*[,:-]?\s*/i;

const idleLimitNs = Math.min(60_000, Math.max(1_000, Number(computerUsePolicy.person_at_mac.idle_ms))) * 1_000_000;
const INACTIVE_FRONT_APPS = /(?:ScreenSaverEngine|loginwindow)/i;

/** Parse a chat sentence for a virtual PC request; returns null for ordinary Mac requests. */
export function guestRequest(say: string): { ask: string } | null {
  const trimmed = say.trim();
  if (!trimmed || !VIRTUAL_PC_PATTERN.test(trimmed)) return null;
  const stripped = trimmed
    .replace(LEADING_VIRTUAL_PC, '')
    .replace(INLINE_VIRTUAL_PC, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { ask: stripped || trimmed };
}

/** Observe the Mac without reading clipboard contents or sending input to it. */
export function macWatch(run: MacRun): MacWatch {
  const sends = 0;

  function safeRun(file: string, args: string[]): { status: number | null; stdout: string } {
    try {
      return run(file, args);
    } catch {
      return { status: null, stdout: '' };
    }
  }

  function front(): string | null {
    const res = safeRun('lsappinfo', ['front']);
    return res.status === 0 ? res.stdout.trim() || null : null;
  }

  return {
    front,
    clipboardHash(): string {
      // NSPasteboard.changeCount observes all formats without fetching any clipboard data.
      const res = safeRun('osascript', ['-l', 'JavaScript', '-e', 'ObjC.import("AppKit"); $.NSPasteboard.generalPasteboard.changeCount.js']);
      const value = res.stdout.trim();
      return res.status === 0 && /^(0|[1-9]\d*)$/.test(value) && Number.isSafeInteger(Number(value)) ? value : '';
    },
    personActive(): boolean {
      const idle = safeRun('ioreg', ['-c', 'IOHIDSystem']);
      if (idle.status !== 0) return false;
      const match = idle.stdout.match(/"?HIDIdleTime"?\s*=\s*(\d+)/);
      if (!match) return false;
      const idleNs = Number(match[1]);
      if (!Number.isFinite(idleNs) || idleNs >= idleLimitNs) return false;

      const frontApp = front();
      if (!frontApp || INACTIVE_FRONT_APPS.test(frontApp)) return false;
      return true;
    },
    hostSends(): number {
      return sends;
    },
  };
}
