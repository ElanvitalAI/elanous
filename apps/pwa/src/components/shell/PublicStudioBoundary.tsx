'use client';

import { usePathname } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { markStarted } from '@/lib/boot-watch';

/** Public studio pages and the pages a web link opens must not require a connected device or the app shell. */
export function PublicStudioBoundary({ children, app }: { children: ReactNode; app: ReactNode }) {
  const pathname = usePathname();
  const bare = /^\/(?:studios\/[^/]+|design\/link|apps\/run)\/?$/.test(pathname ?? '');
  // The device gate tells the page's watch that the screen stands; here there is no gate, and the watch would put «taking long» over it.
  useEffect(() => { if (bare) markStarted(); }, [bare]);
  return <>{bare ? children : app}</>;
}
