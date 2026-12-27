'use client';

import { useEffect, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { LOSS_WORDS, type FeatureLoss } from '../../../../../src/maturity/desktop-features';
import type { ApprovalChoice, ToolApprovalRequest } from './use-tool-approval';
import { useWords, useKorean, BROWSER_CHAT_APPROVAL_TIMEOUT_MS, type Words } from '@/lib/screen-words';
import { approvalTitle } from '@/components/chat/approval-title';

/** CHAT-OPENS-EVERY-SCREEN — closing something with work in it: said as what is lost, not as a tool and its arguments. */
function closeQuestion(raw: unknown): { label: string; loss: string } | null {
  const input = raw as { verb?: unknown; label?: unknown; loss?: unknown } | null | undefined;
  return input?.verb === 'close' && typeof input.label === 'string' && typeof input.loss === 'string' && input.loss in LOSS_WORDS
    ? { label: input.label, loss: LOSS_WORDS[input.loss as FeatureLoss] } : null;
}

function argumentText(raw: unknown): string {
  if (raw === undefined) return '';
  if (typeof raw === 'string') return raw;
  try { return JSON.stringify(raw, null, 2) ?? ''; } catch { return ''; }
}

function argumentSummary(raw: unknown): string {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const input = raw as Record<string, unknown>;
    for (const name of ['file_path', 'filePath', 'path', 'command', 'cmd']) {
      if (typeof input[name] === 'string') return input[name].slice(0, 80);
    }
  }
  return argumentText(raw).replace(/\s+/g, ' ').slice(0, 80);
}

export function BrowserCreditPriceDetails({ credit, words }: { credit: { price?: string; remaining?: string; previouslyPressed: boolean }; words: Words }) {
  return <div data-browser-credit-price>
    <p>{credit.price ? words('Spend {price}?', { price: credit.price }) : words('The price is not shown')}</p>
    {credit.remaining && <p>{words('Remaining')}: {credit.remaining}</p>}
    {credit.previouslyPressed && <p>{words('This was pressed before. Check the page before allowing again.')}</p>}
  </div>;
}

export function ToolApprovalSheet({ request, onStop, receivedAt, onChoose, onCancel, interruptedRequest, onResume, onDismissInterrupted }: {
  request: ToolApprovalRequest | null;
  /** The card covers the chat's own Stop button, so it carries one. */
  onStop?: () => void;
  receivedAt: number;
  onChoose: (request: ToolApprovalRequest, choice: ApprovalChoice) => void;
  onCancel: (request: ToolApprovalRequest) => void;
  interruptedRequest?: ToolApprovalRequest | null;
  onResume?: () => void;
  onDismissInterrupted?: () => void;
}) {
  const deviceWords = useWords();
  const korean = useKorean();
  const raw = request?.toolCall.rawInput as { browserConfirmation?: { credit?: { price?: string; remaining?: string; previouslyPressed: boolean }; kind?: string; site: string; button: string; fields: { name: string; value: string; password: boolean; sent?: boolean }[] } } | undefined;
  const candidate = raw?.browserConfirmation;
  const browser = (request?.toolCall.title === 'desktop_browser_upload' || request?.toolCall.title === 'desktop_browser_downloads' || request?.toolCall.title === 'desktop_browser_fill_credential' || request?.toolCall.title === 'desktop_browser_click' || request?.toolCall.title === 'desktop_browser_type')
    && candidate && typeof candidate.site === 'string' && typeof candidate.button === 'string' && Array.isArray(candidate.fields)
    && candidate.fields.every(f => f && typeof f.name === 'string' && typeof f.value === 'string' && typeof f.password === 'boolean') ? candidate : undefined;
  const signIn = browser?.kind === 'saved-sign-in';
  const closing = request?.toolCall.title.endsWith('feature_control') ? closeQuestion(request.toolCall.rawInput) : null;
  // All permission cards follow the screen language, including a paid studio call and a close question.
  const words: Words = deviceWords;
  const name = request ? approvalTitle(request.toolCall.title, korean, words) : null;
  const unknown = !browser && !closing && name?.unknown === true;
  const undescribed = !browser && !closing && !!name && !name.unknown && !name.described;
  // A tool the app cannot describe is not offered «always» the first time; after a person has let it run once, they know it.
  const allowedOnce = useRef(new Set<string>());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!request || request.timeoutMs === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [request]);
  const text = request ? argumentText(request.toolCall.rawInput) : '';
  const summary = request ? argumentSummary(request.toolCall.rawInput) : '';
  const remaining = Math.max(0, Math.ceil((receivedAt + (request?.timeoutMs ?? BROWSER_CHAT_APPROVAL_TIMEOUT_MS) - now) / 1000));
  return (
    <Dialog open={request !== null || !!interruptedRequest} onOpenChange={(open: boolean) => { if (!open && request) onCancel(request); else if (!open) onDismissInterrupted?.(); }}>
      <DialogContent className="max-w-lg">
        {!request && interruptedRequest && <>
          <DialogHeader>
            <DialogTitle>{words('Work interrupted')}</DialogTitle>
            <DialogDescription>{words('The approval was cancelled. Resume to continue; changes will need approval again.')}</DialogDescription>
          </DialogHeader>
          <p className="text-sm">{words('Tool: {tool}', { tool: approvalTitle(interruptedRequest.toolCall.title, korean, words).label })}</p>
          <DialogFooter>
            <Button onClick={onResume}>{words('Resume')}</Button>
            <Button variant="outline" onClick={onDismissInterrupted}>{words('Dismiss')}</Button>
          </DialogFooter>
        </>}
        {request && (
          <>
            <DialogHeader>
              <DialogTitle>{closing ? words('Close {label}?', { label: words(closing.label) }) : signIn ? words('Use saved sign-in?') : words('Run this action?')}</DialogTitle>
              <DialogDescription>{closing ? `${words(closing.loss)}.` : browser ? `${browser.site} · ${words(browser.button)}` : words('Tool: {tool}', { tool: name!.label })}</DialogDescription>
            </DialogHeader>
            {browser && <div className="max-h-64 overflow-auto whitespace-pre-wrap break-all text-sm">
              <p>{words('Site')}: {browser.site}</p><p>{words('Button')}: {words(browser.button)}</p>
              {browser.credit && <BrowserCreditPriceDetails credit={browser.credit} words={words} />}
              <p>{words('Fields')}</p>
              {browser.fields.map((field, index) => <p key={index}>{signIn || browser.kind?.startsWith('file-') ? words(field.name) : field.name}: {field.password || browser.kind?.startsWith('file-') ? words(field.value) : field.value}{field.sent === false ? ` (${words('Not sent')})` : ''}</p>)}
            </div>}
            {undescribed && <div className="text-sm">
              <p>{words('This app has no description for this tool yet. Check where the call goes and what it sends.')}</p>
              <p>{words('Called on: {server}', { server: name.server ?? words('not said') })}</p>
            </div>}
            {!browser && !closing && summary && <p className="truncate font-mono text-sm" title={summary}>{summary}</p>}
            {!browser && text && (
              <details className="text-sm" open={undescribed || undefined}>
                <summary className="cursor-pointer">{words('Details')}</summary>
                <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-muted p-2">{text}</pre>
              </details>
            )}
            {request.timeoutMs !== null && <p className="text-xs text-muted-foreground" aria-live="off">{words('Time left: {seconds}s', { seconds: remaining })}</p>}
            {unknown && <p role="alert">{words('This action has no name, so it cannot be allowed. Reject it and ask again.')}</p>}
            <DialogFooter className="flex-wrap gap-2">
              <Button disabled={unknown} onClick={() => { allowedOnce.current.add(request.toolCall.title); onChoose(request, 'allow_once'); }}>{words('Allow once')}</Button>
              {/* Every close that would lose something asks again, so «always» is not offered for it. */}
              {!browser?.credit && !closing && (!undescribed || allowedOnce.current.has(request.toolCall.title)) && request.options.some(o => o.kind === 'allow_always') && <Button variant="outline" disabled={unknown} onClick={() => onChoose(request, 'allow_always')}>{words(signIn ? 'Always for this site' : 'Always allow this tool')}</Button>}
              <Button variant="outline" onClick={() => onChoose(request, 'reject_once')}>{words('Reject')}</Button>
              {onStop && <Button variant="outline" onClick={() => { onStop(); onCancel(request); }}>{words('Stop answer')}</Button>}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
