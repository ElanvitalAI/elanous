'use client';

// HQ-DOOR — Design at the outside door of a headquarters: locked or ended, the drawing is taken out of the page and waits in its memory, with what is not
// saved yet, for the finger of the same device. A plain design link has no such door, and nothing changes there.
import { type ReactNode, useEffect, useSyncExternalStore } from 'react';
import { OutsideLock } from '@/components/shell/OutsideLock';
import { stepMissing } from '@/lib/design/link-client';
import { lookAtDoor } from '@/lib/outside-lock';
import { atTheDoor } from '@/lib/outside-storage';

const never = (): (() => void) => () => {};
export function LockedAtDoor({ children }: { children: ReactNode }) {
  const door = useSyncExternalStore(never, () => atTheDoor(), () => false);
  useEffect(() => (door ? stepMissing.subscribe(() => { if (stepMissing.get()) void lookAtDoor(); }) : undefined), [door]);
  return door ? <OutsideLock>{children}</OutsideLock> : <>{children}</>;
}
