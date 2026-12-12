import { StockViewLauncher } from '@/components/views/GraphRunView';
import { ChatErrorBoundary } from '@/components/chat/ChatErrorBoundary';
import { ChatPanel } from '@/components/chat/ChatPanel';
import { CenterTerminalSplit } from '@/components/chat/CenterTerminalSplit';

export default function ChatPage() {
  return (
    <ChatErrorBoundary>
      <div className="flex h-full min-h-0 flex-col">
        <StockViewLauncher />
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
