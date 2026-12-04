'use client';

// DESKTOP-UTILITIES-MENU — /utility?id=<id>: one unit service from the registry (graphs/policies/desktop-utilities.yaml).
// useSearchParams needs a Suspense boundary in the static export; the screen re-keys when the id changes.
import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { UtilityScreen } from '@/components/utilities/UtilityScreen';

function ByQuery() {
  const id = useSearchParams()?.get('id') ?? '';
  return <UtilityScreen key={id} id={id} />;
}

export default function UtilityPage() {
  return <Suspense fallback={null}><ByQuery /></Suspense>;
}
