import { ChatErrorBoundary } from '@/components/chat/ChatErrorBoundary';
import { ChatPanel } from '@/components/chat/ChatPanel';
import { CenterTerminalSplit } from '@/components/chat/CenterTerminalSplit';

export default function ChatPage() {
  return (
    <ChatErrorBoundary>
      <CenterTerminalSplit
        desktopChat={<ChatPanel />}
        webChat={<ChatPanel showConversationList mobileSimple />}
      />
    </ChatErrorBoundary>
  );
}
