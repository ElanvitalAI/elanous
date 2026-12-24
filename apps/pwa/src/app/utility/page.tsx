'use client';

// DESKTOP-UTILITIES-MENU — /utility?id=<id>: one unit service from the registry (graphs/policies/desktop-utilities.yaml).
// useSearchParams needs a Suspense boundary in the static export; the screen re-keys when the id changes.
import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { DESKTOP_UTILITIES } from '@/lib/desktop-utilities';
import { shownUtilities, utilityHref } from '../../../../../src/maturity/desktop-utilities';
import { UtilityScreen } from '@/components/utilities/UtilityScreen';

function ByQuery() {
  // With no id (the rail's Utilities opened by words): the first one, as a click on the rail does.
  const id = useSearchParams()?.get('id') ?? shownUtilities(DESKTOP_UTILITIES, { advanced: false }).find((item) => utilityHref(item).startsWith('/utility'))?.id ?? '';
  return <UtilityScreen key={id} id={id} />;
}

export default function UtilityPage() {
  return <Suspense fallback={null}><ByQuery /></Suspense>;
}
