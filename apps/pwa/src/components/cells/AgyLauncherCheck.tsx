'use client';
// An Antigravity terminal opens only when the daemon has said where the program is. Until then its place says so, and when
// the question got no answer it offers to ask again (FU-TERMINAL-LAUNCHERS-AGY-SLOW).
import type { DesktopTerminalLauncherStatus } from '../../../../../src/maturity/desktop-terminal-launchers';
import { useWords } from '@/lib/screen-words';

/** The daemon answered about Antigravity. «Not installed» (`null`) is an answer too; only a missing row or value is none. */
export function agyAnswered(body: { launchers?: unknown }): boolean {
  const rows = Array.isArray(body?.launchers) ? body.launchers as Partial<DesktopTerminalLauncherStatus>[] : [];
  return rows.some((row) => row?.id === 'agy' && row.resolvedPath !== undefined);
}

export function AgyLauncherCheck({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  const t = useWords();
  return (
    <div data-el="terminal.agy.check" className="flex items-center gap-2 p-3 text-xs text-muted-foreground">
      <p role={failed ? 'alert' : 'status'}>{t(failed ? 'Could not check Antigravity.' : 'Checking Antigravity…')}</p>
      {failed && <button type="button" className="underline" onClick={onRetry}>{t('Try again')}</button>}
    </div>
  );
}
