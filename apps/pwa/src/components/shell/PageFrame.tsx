'use client';

// ONE-DESIGN-BASE (DESIGN.md «Layout») — the one frame of a page that is read from top to bottom: the same width, the same title place, the
// page's own buttons on the right of the title. Screens that fill the window (chat, terminal, canvas, rooms) do not use it.
// The phone's app lays its round buttons over the page and says how much room they take (--phone-side): nothing of a page may lie under them.
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface PageFrameProps {
  readonly title: ReactNode;
  /** One sentence at most. */
  readonly lead?: ReactNode;
  readonly actions?: ReactNode;
  /** `wide` for lists of cards; the default is the reading width. */
  readonly width?: 'reading' | 'wide';
  readonly children: ReactNode;
}

export function PageFrame({ title, lead, actions, width = 'reading', children }: PageFrameProps) {
  return (
    <div className={cn('mx-auto w-full space-y-6 px-6 py-6 pr-[max(1.5rem,var(--phone-side,0px))] pb-[max(1.5rem,var(--phone-below,0px))]', width === 'wide' ? 'max-w-5xl' : 'max-w-3xl')}>
      <header className={cn('flex min-h-8 justify-between gap-4', lead ? 'items-start' : 'items-center')}>
        <div className="min-w-0">
          <h1 className="text-xl font-semibold">{title}</h1>
          {lead && <p className="mt-0.5 text-sm text-muted-foreground">{lead}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

/** A titled part of a page. */
export function PageSection({ title, actions, children }: { readonly title: ReactNode; readonly actions?: ReactNode; readonly children: ReactNode }) {
  return (
    <section className="space-y-2">
      <div className="flex min-h-6 items-center justify-between gap-4">
        <h2 className="text-sm font-semibold">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}
