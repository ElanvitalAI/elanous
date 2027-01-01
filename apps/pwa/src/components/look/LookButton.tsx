'use client';

// LOOK-AT-THIS — the one icon beside the microphone: press it, or hold it while speaking.
import { useEffect, useRef, useState } from 'react';
import { ScanSearch } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { LOOK_BUTTON_EVENT, type LookButtonStep } from '@/lib/look-at-this';
import { useKeysHere, useWords } from '@/lib/screen-words';

const HELD_MS = 350; // not-policy: longer than a click, so letting go means «I have finished speaking»
const say = (step: LookButtonStep): void => { window.dispatchEvent(new CustomEvent<LookButtonStep>(LOOK_BUTTON_EVENT, { detail: step })); };

export function LookButton() {
  const t = useWords(), keys = useKeysHere();
  const { desktop } = useDesktopShell();
  const [whole, setWhole] = useState(false); // a page inside a cell has no window of its own to look at
  const since = useRef(0);
  useEffect(() => { setWhole(typeof window !== 'undefined' && window.top === window); }, []);
  if (!desktop || !whole) return null;
  const key = keys('⌘⇧Space');
  return (
    <Button type="button" size="icon" variant="ghost" data-el="look.button" aria-label={t('Look at this')}
      title={`${t('Look at this · {key}', { key })}\n${t('Press and speak, or hold it while you speak. One picture of this window goes with your words.')}`}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        since.current = Date.now();
        const up = (): void => { window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); if (Date.now() - since.current >= HELD_MS) say('release'); };
        window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
        say('press');
      }}
      onClick={(event) => { if (event.detail === 0) say('press'); }}>
      <ScanSearch className="h-4 w-4" aria-hidden />
    </Button>
  );
}
