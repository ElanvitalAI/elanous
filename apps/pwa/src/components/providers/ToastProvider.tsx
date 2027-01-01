'use client';

import { useSyncExternalStore } from 'react';
import { Toaster } from '@/components/ui/sonner';
import { outsideLock } from '@/lib/outside-lock';

export function ToastProvider({ children }: { children: React.ReactNode }) {
  // A page that is locked at the outside door of a headquarters says nothing.
  const locked = useSyncExternalStore(outsideLock.subscribe, outsideLock.get, () => null) !== null;
  return (
    <>
      {children}
      {!locked && <Toaster />}
    </>
  );
}
