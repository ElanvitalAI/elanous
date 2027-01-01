'use client';

// DESIGN-FREE-CANVAS — /design/studio?board=<id>: the big drawing board (components/design/DesignStudio.tsx). `elanous://design/<id>` opens it.
import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { StudioOf } from '@/components/design/StudioOf';

export default function DesignStudioPage() {
  return <Suspense fallback={null}><DesignStudioRoute /></Suspense>;
}

function DesignStudioRoute() {
  const params = useSearchParams();
  return <StudioOf id={params.get('board') ?? ''} project={params.get('project') ?? undefined} />;
}
