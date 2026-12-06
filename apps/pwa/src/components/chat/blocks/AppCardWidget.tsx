'use client';

// DESKTOP-APPS-FIND-RUN PR3 — «Open Photo Booth» in a chat: the `app_card` tool's answer becomes this card (a structured
// block · no regex on the person's words). The card is the Apps screen's own (RunnableAppCard): Run → confirm once → cell.

import { RunnableAppCard } from '@/components/apps/RunnableAppCard';
import type { AppCard } from '../../../../../../src/maturity/desktop-apps';

export function AppCardWidget({ app, go }: { app: AppCard; go?: (url: string) => void }) {
  return <div data-elanous-chat-app-card className="my-2 max-w-md"><RunnableAppCard app={app} {...(go ? { go } : {})} /></div>;
}
