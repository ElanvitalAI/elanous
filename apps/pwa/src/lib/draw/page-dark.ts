'use client';

// Whether the page is dark now. Every theme says it in globals.css (`color-scheme`), so a new theme needs no line here.
import { useEffect, useState } from 'react';

const dark = (): boolean => getComputedStyle(document.documentElement).colorScheme.includes('dark');
export function usePageDark(): boolean {
  const [now, setNow] = useState(false);
  useEffect(() => {
    if (typeof getComputedStyle !== 'function' || typeof MutationObserver !== 'function') return undefined; // a page without styles is light
    const read = (): void => setNow(dark());
    read();
    const watch = new MutationObserver(read);
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    return () => watch.disconnect();
  }, []);
  return now;
}
