'use client';

import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

/** Public studio pages must not require a connected device or the app shell. */
export function PublicStudioBoundary({ children, app }: { children: ReactNode; app: ReactNode }) {
  const pathname = usePathname();
  return /^\/studios\/[^/]+\/?$/.test(pathname ?? '') ? <>{children}</> : <>{app}</>;
}
