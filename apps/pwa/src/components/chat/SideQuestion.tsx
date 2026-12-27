'use client';

import { useRef, useState } from 'react';
import { MessageCircleQuestion } from 'lucide-react';
import { generateSessionId } from '@/lib/daemon-session';
import { runChatTurnStreaming, type ChatMessage, type ChatRuntimeContext } from '@/lib/chat-runtime';
import { useWords } from '@/lib/screen-words';

/** Opens the box below. It stands with the message box's own tools: a row of its own left a chat beside a terminal 35 px of conversation. */
export function SideQuestionButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const words = useWords();
  return <button type="button" onClick={onToggle} aria-expanded={open} aria-label={words('Side question')} title={words('Side question')}
    className="flex min-h-11 min-w-11 items-center justify-center rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground">
    <MessageCircleQuestion className="h-3.5 w-3.5" aria-hidden />
  </button>;
}

/** An independent turn: never reuse the main session or its abort controller. Closed it draws nothing and keeps its question and answer. */
/** Beside a terminal the opened question can be one line high: its answer comes to that line. */
const intoView = (answer: HTMLElement | null): void => { answer?.scrollIntoView?.({ block: 'nearest' }); };

export function SideQuestion({ context, onInsert, open }: { context: ChatRuntimeContext; onInsert: (answer: ChatMessage) => void; open: boolean }) {
  const words = useWords();
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<ChatMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);

  async function ask() {
    const text = question.trim();
    if (!text || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    setAnswer(null);
    const transcript = (context.messages ?? []).filter(m => (m.role === 'user' || m.role === 'assistant') && m.text.trim())
      .map(m => `${m.role}: ${m.text}`).join('\n');
    try {
      const result = await runChatTurnStreaming(`Answer the side question using this conversation as context.\n<conversation>\n${transcript}\n</conversation>\nSide question: ${text}`, {
        ...context, sessionId: generateSessionId(), messages: [], setSessionId: () => {}, ephemeral: true,
      });
      if (!result.message.text.trim() || result.message.incomplete) throw new Error(words('No complete answer came back.'));
      setAnswer(result.message);
    } catch (e) {
      setError(e instanceof Error ? e.message : words('Could not answer the side question.'));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  if (!open) return null;
  // Never more than a third of the window and never more than the column has (beside a terminal it is low): it scrolls inside, so the
  // message box under it stays on the screen while an answer runs.
  return <section aria-label={words('Ask without changing the conversation')} className="max-h-[33vh] min-h-11 shrink space-y-2 overflow-y-auto border-t border-border/60 bg-muted/20 px-3 py-2 text-xs">
    <div className="flex flex-wrap items-end gap-2">
      <textarea aria-label={words('Ask without changing the conversation')} placeholder={words('Ask without changing the conversation')} value={question} onChange={e => setQuestion(e.target.value)} rows={1} className="min-w-0 shrink grow basis-40 rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring" />
      <button type="button" onClick={() => void ask()} disabled={busy || !question.trim()} className="rounded-md bg-primary px-3 py-1.5 font-medium text-primary-foreground disabled:opacity-50">{words('Ask side question')}</button>
    </div>
    {busy && <p className="text-muted-foreground">{words('Answering…')}</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {answer && <div ref={intoView} className="space-y-2 rounded-md border border-border/70 bg-muted/30 p-2"><p className="whitespace-pre-wrap text-sm text-foreground">{answer.text}</p><button type="button" onClick={() => { onInsert(answer); setAnswer(null); }} className="rounded-md border border-border bg-background px-2.5 py-1 font-medium text-foreground hover:bg-accent">{words('Insert into conversation')}</button></div>}
  </section>;
}
