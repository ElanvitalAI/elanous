'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import type { DaemonTerminalSummary } from '@/lib/daemon-client';
import { TerminalPanel } from '@/components/terminal/TerminalPanel';
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';
import { DESKTOP_MODE_QUERY } from '@/lib/desktop-space';
import { termPtySelectionHref } from './pty-selection-url';

const PTY_QUERY_KEY = 'pty';

function TerminalPageContents(): React.ReactElement {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [browser, setBrowser] = useState(false);
  useEffect(() => {
    if (!isDesktopUserAgent(navigator.userAgent)) {
      setBrowser(true);
      return;
    }
    const query = new URLSearchParams(window.location.search);
    query.set(DESKTOP_MODE_QUERY, 'terminal');
    router.replace(`/chat/?${query}`);
  }, [router]);

  const initialPtyId = searchParams?.get(PTY_QUERY_KEY) || null;
  const handlePtySelection = useCallback((terminal: DaemonTerminalSummary): void => {
    const href = termPtySelectionHref(window.location.href, terminal.id);
    if (href !== null) router.replace(href);
  }, [router]);

  if (!browser) return <div className="p-6 text-sm text-muted-foreground">Loading…</div>;
  return <TerminalPanel initialPtyId={initialPtyId} onPtySelection={handlePtySelection} />;
}

export default function TerminalPage(): React.ReactElement {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">Loading…</div>}>
      <TerminalPageContents />
    </Suspense>
  );
}
