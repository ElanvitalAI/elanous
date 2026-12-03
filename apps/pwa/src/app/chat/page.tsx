import { ChatErrorBoundary } from '@/components/chat/ChatErrorBoundary';
import { ChatPanel } from '@/components/chat/ChatPanel';
import { CenterTerminalSplit } from '@/components/chat/CenterTerminalSplit';

export default function ChatPage() {
  return (
    <ChatErrorBoundary>
      {/* DESKTOP-PANELS-LAYOUT — in the desktop app the chat can split a terminal below / beside it. */}
      <CenterTerminalSplit>
        <ChatPanel showConversationList mobileSimple />
      </CenterTerminalSplit>
    </ChatErrorBoundary>
  );
}
