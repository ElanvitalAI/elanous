'use client';

import { useWords } from '@/lib/screen-words';

export function Numbers() {
  const t = useWords();
  return <p>{t('Coming soon')}</p>;
}
