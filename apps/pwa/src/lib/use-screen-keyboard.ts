'use client';

import { useEffect, useState } from 'react';

// not-policy: 화면 자판으로 볼 높이. iPad 의 접힌 자판 막대(약 60px)는 자판이 아니다
const KEYBOARD_MIN_PX = 150;

/** The height left above the on-screen keyboard, or null when no keyboard covers the page. iPad and iPhone Safari lay the
 *  keyboard over the page without telling the layout: only visualViewport shrinks. Pinch zoom shrinks it too (scale). */
export function heightAboveKeyboard(view: { height: number; scale: number } | null | undefined, pageHeight: number, typing: boolean): number | null {
  if (!view || !typing || view.scale > 1.01) return null;
  return pageHeight - view.height >= KEYBOARD_MIN_PX ? Math.round(view.height) : null;
}

/** Follows the on-screen keyboard while a field inside <main> is being typed in. */
export function useScreenKeyboard(): number | null {
  const [height, setHeight] = useState<number | null>(null);
  useEffect(() => {
    const view = typeof window === 'undefined' ? null : window.visualViewport;
    if (!view) return;
    let later: ReturnType<typeof setTimeout> | undefined;
    const measure = (): number | null => {
      const field = document.activeElement;
      const typing = !!field?.closest('main') && (field.matches('textarea, input') || (field as HTMLElement).isContentEditable);
      // Not innerHeight: Safari shrinks that too once the page has moved.
      return heightAboveKeyboard(view, document.documentElement.clientHeight, typing);
    };
    const read = (): void => {
      clearTimeout(later);
      const next = measure();
      if (next === null) {
        // A finger on «send» takes the focus from the field first and clicks after: growing the page in between moved the
        // button away and the click landed beside it. So the page shrinks at once and grows back a moment later.
        // wait-reason: the click of the same touch follows within a few ms; Safari's keyboard takes about 250 ms to slide away
        later = setTimeout(() => setHeight(measure()), 300);
        return;
      }
      setHeight(next);
      // The page now fits above the keyboard, so the scroll Safari made to show the field would only hide the top.
      if (window.scrollY > 0 || view.offsetTop > 0) window.scrollTo(0, 0);
    };
    view.addEventListener('resize', read);
    view.addEventListener('scroll', read);
    document.addEventListener('focusin', read);
    document.addEventListener('focusout', read);
    return () => { clearTimeout(later); view.removeEventListener('resize', read); view.removeEventListener('scroll', read); document.removeEventListener('focusin', read); document.removeEventListener('focusout', read); };
  }, []);
  return height;
}
