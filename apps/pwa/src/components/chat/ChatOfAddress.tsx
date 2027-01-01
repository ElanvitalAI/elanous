'use client';

import { useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { useDaemon } from '@/components/providers/DaemonProvider';

/**
 * An address that names a conversation (`/chat?session=<id>`) opens that one. A page that loads reads it by itself
 * (lib/daemon-session.ts); a press inside the app does not load the page, and the one that was open would stay.
 * Only when the name in the address changes: whoever then picks another conversation from the list keeps it.
 */
export function ChatOfAddress(): null {
  const named = useSearchParams()?.get('session') ?? '', { sessionId, setSessionId } = useDaemon();
  useEffect(() => {
    if (named && named !== sessionId) setSessionId(named);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each name that arrives
  }, [named]);
  return null;
}
