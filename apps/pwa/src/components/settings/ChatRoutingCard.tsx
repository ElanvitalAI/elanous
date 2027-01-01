'use client';

// ChatRoutingCard — dogfood polish (2026-05-14 EoD #8).
//
// Automatic routing preference (default OFF).
//
// Source of truth: localStorage via `chat-routing-storage`. Subscribes
// on mount so flips from another tab take effect without a refresh.

import { useEffect, useState } from 'react';

import {
  DEFAULT_CHAT_ROUTING,
  getChatRouting,
  setAutoRouting,
  subscribeChatRouting,
  type ChatRoutingState,
} from '@/lib/chat-routing-storage';
import { useWords } from '@/lib/screen-words';
import { SettingsCard } from './SettingsCard';

export function ChatRoutingCard() {
  const t = useWords();
  const [state, setState] = useState<ChatRoutingState>(DEFAULT_CHAT_ROUTING);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
    setState(getChatRouting());
    return subscribeChatRouting(setState);
  }, []);

  const toggleAuto = (next: boolean): void => {
    setAutoRouting(next);
    setState((s) => ({ ...s, autoRouting: next }));
  };

  return (
    <SettingsCard data-testid="chat-routing-settings" title={t('Sort messages by kind')}>
      <label data-testid="chat-routing-auto" className="flex items-start gap-2 text-sm" data-active={mounted && state.autoRouting ? 'true' : 'false'}>
        <input
          type="checkbox"
          checked={mounted ? state.autoRouting : DEFAULT_CHAT_ROUTING.autoRouting}
          onChange={(e) => toggleAuto(e.target.checked)}
        />
        <span>
          {t('Automatic routing')}
          <span className="mt-0.5 block text-xs text-muted-foreground">
            {t('While you type, Elanous guesses what the message is (plan, build, review, research, quick, picture). Sending stays the same. Off: nothing is sent for sorting.')}
          </span>
        </span>
      </label>
    </SettingsCard>
  );
}
