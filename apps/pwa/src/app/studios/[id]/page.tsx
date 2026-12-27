import React from 'react';
import { notFound } from 'next/navigation';
import { bundledPublicStudios, StudioPublicPage } from '../../../lib/studio-public-bundled';

export function generateStaticParams() {
  return bundledPublicStudios().map(studio => ({ id: studio.id }));
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const studio = bundledPublicStudios().find(row => row.id === id);
  if (!studio) notFound();
  return <StudioPublicPage studio={studio} />;
}
