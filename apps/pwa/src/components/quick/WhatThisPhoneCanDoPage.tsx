'use client';

// WHAT-THIS-PHONE-CAN-DO — «What this phone can do»: one page that is true for this phone and this computer.
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { PageFrame, PageSection } from '@/components/shell/PageFrame';
import { Button, buttonVariants } from '@/components/ui/button';
import { useKorean, useWords } from '@/lib/screen-words';
import { buildWhatRows, readComputerFacts, readPhoneFacts, type ComputerFacts, type PhoneFacts, type WhatRow } from '@/lib/what-this-phone-can-do';
import { cn } from '@/lib/utils';

function RowList({ rows }: { readonly rows: readonly WhatRow[] }) {
  const words = useWords();
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
      {rows.map((row) => (
        <li key={row.id} data-what-row={row.id} data-can={String(row.can)} className="flex min-h-12 items-start gap-3 px-3 py-2.5">
          {row.can
            ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" strokeWidth={1.75} aria-hidden />
            : <XCircle className="mt-0.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />}
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">{words(row.title)}</p>
            <p className={cn('text-xs', row.can ? 'text-muted-foreground' : 'text-amber-700 dark:text-amber-400')}>
              {words(row.detail, row.values)}
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function WhatThisPhoneCanDoPage() {
  const { client } = useDaemon();
  const words = useWords();
  const korean = useKorean();
  const [phone, setPhone] = useState<PhoneFacts | null>(null);
  const [computer, setComputer] = useState<ComputerFacts | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setPhone(readPhoneFacts());
    try {
      const nextComputer = await readComputerFacts(client, korean);
      setComputer(nextComputer);
    } finally {
      setBusy(false);
    }
  }, [client, korean]);

  useEffect(() => {
    void load();
  }, [load]);

  const rows = useMemo(() => (phone && computer ? buildWhatRows(phone, computer) : []), [phone, computer]);
  const phoneRows = rows.filter((row) => row.group === 'phone');
  const computerRows = rows.filter((row) => row.group === 'computer');

  return (
    <div data-el="quick-what.page">
      <PageFrame
        title={words('What this phone can do')}
        lead={words('What works right now on this phone and this computer.')}
        actions={(
          <>
            <Link href="/quick" data-el="quick-what.back" className={buttonVariants({ variant: 'ghost', className: 'max-sm:h-11' })}>
              {words('Quick things')}
            </Link>
            <Button variant="outline" className="max-sm:h-11" data-el="quick-what.refresh" disabled={busy} onClick={() => void load()}>
              <RefreshCw className={cn('mr-1.5 size-4', busy && 'animate-spin')} strokeWidth={1.75} aria-hidden />
              {words('Refresh')}
            </Button>
          </>
        )}
      >
        {(!phone || !computer) && (
          <p role="status" className="text-sm text-muted-foreground">{words('Checking this phone and computer…')}</p>
        )}
        {phone && computer && (
          <div className="space-y-6">
            <div data-el="quick-what.phone">
              <PageSection title={words('This phone')}>
                <RowList rows={phoneRows} />
              </PageSection>
            </div>
            <div data-el="quick-what.computer">
              <PageSection
                title={words('This computer')}
                actions={!computer.reached && (
                  <Button variant="outline" size="sm" data-el="quick-what.away" disabled={busy} onClick={() => void load()}>
                    {words('Try again')}
                  </Button>
                )}
              >
                <RowList rows={computerRows} />
              </PageSection>
            </div>
          </div>
        )}
      </PageFrame>
    </div>
  );
}
