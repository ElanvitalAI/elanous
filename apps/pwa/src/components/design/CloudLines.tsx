'use client';

/** Quiet lines under «Documents»: how much of the storage is used, what is missing when it is full, and which document was kept twice. */
import { useWords } from '@/lib/screen-words';
import type { DesignCloudState } from '@/lib/design/design-boards-client';

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
/** Rounded up, so that «needed» is never too little. */
export function roomText(bytes: number): string {
  let n = Math.max(0, bytes), unit = 0;
  while (n > 1023 && unit < UNITS.length - 1) { n /= 1024; unit++; }
  return `${unit === 0 || n >= 100 ? Math.ceil(n) : Math.ceil(n * 10) / 10} ${UNITS[unit]}`;
}

export function CloudLines({ cloud }: { readonly cloud: DesignCloudState }) {
  const t = useWords(), full = cloud.state === 'full' && cloud.needBytes, use = (full || cloud.state === 'synced') && cloud.use;
  if (!use && !full && cloud.kept.length === 0) return null;
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      {use && <p data-el="design.home.storage">{t('Storage: {used} of {limit}, {design} of it Design', { used: roomText(use.usedBytes), limit: roomText(use.limitBytes), design: roomText(use.designBytes) })}</p>}
      {full && <p data-el="design.home.full" role="status" className="text-foreground">{t('Your storage is full: {need} more is needed to keep every document in the cloud. Until then they stay on this computer.', { need: roomText(cloud.needBytes!) })}</p>}
      {cloud.kept.map((row) => <p key={`${row.at}${row.copy}`} data-el="design.home.kept-both" role="status" className="text-foreground">{t('Two computers changed “{title}”. Both versions are here; the one from this computer is “{copy}”.', { title: row.title, copy: row.copy })}</p>)}
    </div>
  );
}
