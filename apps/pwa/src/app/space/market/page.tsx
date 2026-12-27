'use client';

import { useEffect, useState } from 'react';
import { useOptionalNexusClient } from '@/nexus/hooks/use-nexus-context';
import { StudioMarketView } from './studio-market-view';

export default function EnterpriseMarketBrowsePage() {
  const client = useOptionalNexusClient();
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  // The catalog panel used an unimplemented daemon route; the signed studio shelf
  // is the working marketplace entry and supplies its own loading/error states.
  return mounted && client ? <StudioMarketView client={client} /> : null;
}
