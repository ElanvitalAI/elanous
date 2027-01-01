'use client';

// ONE-DESIGN-BASE — a failure on a page: one plain sentence, and what the program itself said only for the person who opens it.
import type { ReactNode } from 'react';
import { useWords } from '@/lib/screen-words';
import { cn } from '@/lib/utils';

export function PlainError({ children, raw, className, ...rest }: {
  readonly children: ReactNode;
  readonly raw?: string | null | undefined;
  readonly className?: string;
  readonly 'data-testid'?: string;
}) {
  const t = useWords();
  return (
    <div role="alert" className={cn('text-sm text-destructive', className)} {...rest}>
      <p>{children}</p>
      {raw && (
        <details className="mt-1 text-xs text-muted-foreground">
          <summary>{t('What the program said')}</summary>
          <code className="block break-all font-mono">{raw}</code>
        </details>
      )}
    </div>
  );
}
