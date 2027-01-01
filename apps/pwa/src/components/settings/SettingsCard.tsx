'use client';

// ONE-DESIGN-BASE (DESIGN.md) — the one look of a card on the Settings page: title, one sentence, its own buttons on the right.
import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import type { SyncStatus } from '@/lib/model-tier-sync';
import { useWords } from '@/lib/screen-words';
import { cn } from '@/lib/utils';

type SettingsCardProps = Omit<ComponentPropsWithoutRef<'section'>, 'title'> & {
  readonly title: ReactNode;
  readonly lead?: ReactNode;
  readonly actions?: ReactNode;
};

export function SettingsCard({ title, lead, actions, className, children, ...rest }: SettingsCardProps) {
  return (
    <section className={cn('min-w-0 space-y-3 rounded-lg border border-border bg-card p-4', className)} {...rest}>
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">{title}</h3>
          {lead && <p className="mt-0.5 text-xs text-muted-foreground">{lead}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

/** The look of a select in a card (an <Input> has the same size). */
export const SELECT_CLASS = 'h-8 w-full min-w-0 rounded-lg border border-input bg-card px-2.5 text-sm';

const SYNC: Partial<Record<SyncStatus, { text: string; tone: string; title?: string }>> = {
  syncing: { text: 'Syncing…', tone: 'text-muted-foreground' },
  synced: { text: 'Synced', tone: 'text-emerald-700 dark:text-emerald-400' },
  offline: { text: 'Saved on this device', tone: 'text-amber-700 dark:text-amber-400', title: 'Elanous is not answering. The choice is kept here and sent when it is back.' },
  error: { text: 'Not synced', tone: 'text-destructive', title: 'Elanous refused the change. Your choice is still kept on this device.' },
};

export function SyncNote({ status, testId }: { readonly status: SyncStatus; readonly testId: string }) {
  const t = useWords();
  const note = SYNC[status];
  if (!note) return null;
  return <span className={cn('text-[11px]', note.tone)} data-testid={testId} title={note.title ? t(note.title) : undefined}>{t(note.text)}</span>;
}
