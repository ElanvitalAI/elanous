'use client';

import { Suspense, useState } from 'react';
import { AgentsList } from '@/components/agents/agents-list';
import { PageFrame } from '@/components/shell/PageFrame';
import { Button } from '@/components/ui/button';
import { useWords } from '@/lib/screen-words';
import BotTemplate from './bot-template';

export default function AgentsPage(): React.ReactElement {
  const t = useWords();
  const [showTemplate, setShowTemplate] = useState(false);
  return (
    <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">{t('Loading…')}</div>}>
      <PageFrame title={showTemplate ? t('Bot template') : t('Agents')} width="wide" actions={(
        <Button type="button" variant="ghost" onClick={() => setShowTemplate(!showTemplate)}>
          {showTemplate ? t('Back to agents') : t('Make a bot template')}
        </Button>
      )}>
        {showTemplate ? <BotTemplate /> : <AgentsList />}
      </PageFrame>
    </Suspense>
  );
}
