'use client';

// DESKTOP-HOME-FIRST-SCREEN — the one status dot (four words · theme tokens --status-* via STATUS_COLOR).
import { cn } from '@/lib/utils';
import { STATUS_COLOR, type StatusWord } from '@/lib/desktop-home';

export function StatusDot({ status, label, className }: { status: StatusWord; label?: string; className?: string }) {
  return <span aria-label={label} role={label ? 'img' : undefined} data-elanous-status={status} className={cn('inline-block size-2 shrink-0 rounded-full', className)} style={{ background: STATUS_COLOR[status] }} />;
}
