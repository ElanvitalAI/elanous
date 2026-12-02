'use client';

import { Suspense } from 'react';
import { AgentsList } from '@/components/agents/agents-list';

export default function AgentsPage(): React.ReactElement {
  return (
    <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">loading…</div>}>
      <AgentsList />
    </Suspense>
  );
}
