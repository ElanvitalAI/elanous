'use client';

import { useMemo } from 'react';
import type { AskAi } from '@/components/markdown/AskPart';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { runChatTurnStreaming } from '@/lib/chat-runtime';
import { generateSessionId } from '@/lib/daemon-session';

/** One question to the person's own AI, as the chat's side question asks it: no chat is made or changed. */
export function useAskAi(): AskAi {
  const daemon = useOptionalDaemon(); // the page behind a web link has no daemon, and there nothing is asked
  return useMemo(() => async (text, signal) => {
    if (!daemon) throw new Error('no answer');
    const { client, config } = daemon;
    const { message } = await runChatTurnStreaming(text, { client, provider: config.provider, sessionId: generateSessionId(), messages: [], setSessionId: () => {}, ephemeral: true }, { signal });
    if (!message.text.trim() || message.incomplete) throw new Error('no answer');
    return message.text;
  }, [daemon]);
}
