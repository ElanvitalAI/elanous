'use client';

import { useEffect } from 'react';
import { fetchPhoneFont } from '@/lib/phone-font';
import { useInPhoneApp } from '@/lib/phone-look';

/** In the phone app only. A browser and the desktop app show the typeface as before. */
export function PhoneFont() {
  const inPhone = useInPhoneApp();
  useEffect(() => {
    if (!inPhone) return;
    const stop = new AbortController();
    void fetchPhoneFont(stop.signal);
    return () => stop.abort();
  }, [inPhone]);
  return null;
}
