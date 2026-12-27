'use client';

import { Suspense, useState } from 'react';
import { AgentsList } from '@/components/agents/agents-list';
import BotTemplate from './bot-template';

export default function AgentsPage(): React.ReactElement {
  const [showTemplate, setShowTemplate] = useState(false);
  return (
    <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">loading…</div>}>
      <button type="button" className="m-6 inline-block underline" onClick={() => setShowTemplate(!showTemplate)}>
        {showTemplate ? 'Back to agents' : 'Make a bot template'}
      </button>
      {showTemplate ? <BotTemplate /> : <AgentsList />}
    </Suspense>
  );
}
