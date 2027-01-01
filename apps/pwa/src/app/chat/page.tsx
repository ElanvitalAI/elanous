import { Suspense } from 'react';
import { ChatErrorBoundary } from '@/components/chat/ChatErrorBoundary';
import { ChatOfAddress } from '@/components/chat/ChatOfAddress';
import { ChatPanel } from '@/components/chat/ChatPanel';
import { CenterTerminalSplit } from '@/components/chat/CenterTerminalSplit';

// DESKTOP-DEFAULT-HOME-GENERIC (0.4.15 Windows rehearsal: a new person's main window opened with a «Stock indicators» bar on top):
// the chat page is the world-general home — domain views (stock indicators …) open only when the person picks them (/stock).
export default function ChatPage() {
  return (
    <ChatErrorBoundary>
      <Suspense fallback={null}><ChatOfAddress /></Suspense>
      <div className="flex h-full min-h-0 flex-col">
        <div className="min-h-0 flex-1">
          <CenterTerminalSplit
            desktopChat={<ChatPanel />}
            webChat={<ChatPanel showConversationList mobileSimple />}
          />
        </div>
      </div>
    </ChatErrorBoundary>
  );
}
