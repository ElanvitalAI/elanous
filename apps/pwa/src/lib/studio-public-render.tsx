import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { PublicStudioBoundary } from '../components/shell/PublicStudioBoundary';
import Page from '../app/studios/[id]/page';
import { StudioPublicPage } from './studio-public-bundled';
import type { StudioDeclaration } from './studio-public-bundled';

/** Render the exported route itself for desktop simulation. */
export async function renderPublicStudio(id: string): Promise<string> {
  const page = await Page({ params: Promise.resolve({ id }) });
  return renderToStaticMarkup(<PathnameContext.Provider value={`/studios/${id}/`}>
    <PublicStudioBoundary app={<p>Connect your device</p>}>{page}</PublicStudioBoundary>
  </PathnameContext.Provider>);
}

/** Render a declaration to exercise its unavailable state. */
export function renderStudioDeclaration(studio: StudioDeclaration): string {
  return renderToStaticMarkup(<StudioPublicPage studio={studio} />);
}
