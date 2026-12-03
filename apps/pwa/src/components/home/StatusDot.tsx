'use client';

// DESKTOP-HOME-FIRST-SCREEN — the one status dot (four words · theme tokens --status-* via STATUS_COLOR).
import { STATUS_COLOR, type StatusWord } from '@/lib/desktop-home';

export function StatusDot({ status, label }: { status: StatusWord; label?: string }) {
  return <span aria-label={label} role={label ? 'img' : undefined} data-elanous-status={status} className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: STATUS_COLOR[status] }} />;
}
