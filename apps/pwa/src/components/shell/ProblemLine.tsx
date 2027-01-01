'use client';

// What went wrong as one plain sentence; what the program wrote is folded under it. A reason the word list knows is said in the open.
import { useWords } from '@/lib/screen-words';
import { cn } from '@/lib/utils';

export function ProblemLine({ said, raw, className, ...rest }: { readonly said: string; readonly raw?: string | null; readonly className?: string; readonly 'data-el'?: string }) {
  const t = useWords();
  const known = raw && t(raw) !== raw ? t(raw) : null;
  return (
    <div role="alert" className={cn('text-sm text-destructive', className)} {...rest}>
      <p>{known ? `${t(said)} ${known}` : t(said)}</p>
      {raw && !known && <details className="text-xs text-muted-foreground"><summary>{t('Details')}</summary><p className="mt-1 break-words">{raw}</p></details>}
    </div>
  );
}
