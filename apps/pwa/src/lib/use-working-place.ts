'use client';

// ADD-A-SERVER-OVER-SSH — the working place as the desktop window tells it. Outside the window, or in an older one, there is no answer and nothing shows.
import { useEffect, useState } from 'react';
import { parseWorkingPlaceNews, WORKING_PLACE_EVENT, workingPlaceUrl, type WorkingPlaceNews } from '../../../../src/maturity/working-place';
import { useDesktopShell } from './desktop-menu-tree';

/** A page drawn without a real window has nobody to ask. */
export const askWorkingPlace = (...ask: Parameters<typeof workingPlaceUrl>): void => { window.open?.(workingPlaceUrl(...ask)); };

export function useWorkingPlace(): WorkingPlaceNews | null {
  const { desktop } = useDesktopShell();
  const [news, setNews] = useState<WorkingPlaceNews | null>(null);
  useEffect(() => {
    if (!desktop) return undefined;
    const hear = (event: Event): void => { const said = parseWorkingPlaceNews((event as CustomEvent).detail); if (said) setNews(said); };
    window.addEventListener(WORKING_PLACE_EVENT, hear);
    askWorkingPlace('status');
    return () => window.removeEventListener(WORKING_PLACE_EVENT, hear);
  }, [desktop]);
  return news;
}
