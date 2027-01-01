'use client';

import { useEffect, useRef, useState } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LOSS_WORDS, type FeatureLoss } from '../../../../../src/maturity/desktop-features';
import { answeredElsewhere, type ApprovalChoice, type ToolApprovalRequest } from './use-tool-approval';
import { FINGER_HELP_WORDS, whereAsked } from '@/lib/finger-needed';
import { inPhoneApp } from '@/lib/phone-finger';
import { useWords, useKorean, BROWSER_CHAT_APPROVAL_TIMEOUT_MS, type Words } from '@/lib/screen-words';
import { askInWords } from '../../../../../src/acp/ask-in-words';
import { approvalTitle } from '@/components/chat/approval-title';
import { BrowserQuestionBody, browserSentence, isBrowserTool, readBrowserAsk } from './browser-question';

/** CHAT-OPENS-EVERY-SCREEN — closing something with work in it: said as what is lost, not as a tool and its arguments. */
function closeQuestion(raw: unknown): { label: string; loss: string } | null {
  const input = raw as { verb?: unknown; label?: unknown; loss?: unknown } | null | undefined;
  return input?.verb === 'close' && typeof input.label === 'string' && typeof input.loss === 'string' && input.loss in LOSS_WORDS
    ? { label: input.label, loss: LOSS_WORDS[input.loss as FeatureLoss] } : null;
}

function argumentText(raw: unknown): string {
  if (raw === undefined) return '';
  if (typeof raw === 'string') return raw;
  // A command and nothing else is read as the command, not as a line of data.
  if (raw && typeof raw === 'object' && Object.keys(raw).length === 1 && typeof (raw as { command?: unknown }).command === 'string') return (raw as { command: string }).command;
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
  /** Ends the whole answer, not only this step. */
  onStop?: () => void;
  receivedAt: number;
  onChoose: (request: ToolApprovalRequest, choice: ApprovalChoice, optionId?: string) => void;
  onCancel: (request: ToolApprovalRequest) => void;
  interruptedRequest?: ToolApprovalRequest | null;
  onResume?: () => void;
  onDismissInterrupted?: () => void;
}) {
  const deviceWords = useWords();
  const korean = useKorean();
  const browser = request && isBrowserTool(request.toolCall.title) ? readBrowserAsk(request.toolCall.rawInput) : undefined;
  const signIn = browser?.kind === 'saved-sign-in';
  // «Which one?»: every answer is one press, and there is no plain yes.
  const answers = browser?.kind?.endsWith('-choice') && request ? request.options.filter((option) => option.kind === 'allow_once' && option.name) : [];
  const closing = request?.toolCall.title.endsWith('feature_control') ? closeQuestion(request.toolCall.rawInput) : null;
  // All permission cards follow the screen language, including a paid studio call and a close question.
  const words: Words = deviceWords;
  const name = request ? approvalTitle(request.toolCall.title, korean, words) : null;
  const unknown = !browser && !closing && name?.unknown === true, elsewhere = !!request && answeredElsewhere(request);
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
  const plain = request && !browser && !closing ? askInWords(request.toolCall.title, request.toolCall.rawInput) : null;
  // The computer tried it and knows what it wanted; the sentence made from the words of the call is only a guess beside it.
  const said = request?.plain && !browser && !closing && !plain?.fold ? request.plain[korean ? 'ko' : 'en'] : null;
  const text = request ? argumentText(request.toolCall.rawInput) : '';
  const summary = request ? argumentSummary(request.toolCall.rawInput) : '';
  const remaining = Math.max(0, Math.ceil((receivedAt + (request?.timeoutMs ?? BROWSER_CHAT_APPROVAL_TIMEOUT_MS) - now) / 1000));
  // «Always», the exact input and Stop stand behind ⋯, folded again for the next question.
  const [moreOf, setMoreOf] = useState<ToolApprovalRequest | null>(null);
  const more = request !== null && moreOf === request;
  // What can be lost or can leave this computer, and a tool the app cannot describe, show their exact input without a press.
  const open = undescribed || plain?.open === true;
  const always = request && !(request.needsFinger && whereAsked().on === 'phone') && !browser?.credit && !closing && (!undescribed || allowedOnce.current.has(request.toolCall.title)) && request.options.some(o => o.kind === 'allow_always');
  const exact = !browser && text ? <pre data-el="tool-approval.exact" className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-2 text-xs">{text}</pre> : null;
  if (!request && !interruptedRequest) return null;
  const card = 'mx-4 mb-3 flex max-h-[60dvh] shrink-0 flex-col gap-2 overflow-y-auto rounded-xl border border-border bg-card p-3 text-sm text-foreground';
  const press = 'max-sm:min-h-11 max-sm:text-base';
  // A card in the chat, not a dialog: the conversation it is about stays readable and nothing takes the keyboard away.
  if (!request) return (
    <section data-el="tool-approval.interrupted" aria-label={words('Work interrupted')} aria-live="polite" className={card}>
      <p className="font-medium">{words('Work interrupted')}</p>
      <p>{words('The approval was cancelled. Resume to continue; changes will need approval again.')}</p>
      <p className="text-muted-foreground">{words('Tool: {tool}', { tool: approvalTitle(interruptedRequest!.toolCall.title, korean, words).label })}</p>
      <div className="flex justify-end gap-2">
        <Button className={press} variant="outline" onClick={onDismissInterrupted}>{words('Dismiss')}</Button>
        <Button className={press} onClick={onResume}>{words('Resume')}</Button>
      </div>
    </section>
  );
  const title = closing ? words('Close {label}?', { label: words(closing.label) }) : signIn ? words('Use saved sign-in?') : words('May I do this?');
  return (
    <section data-el="tool-approval.card" aria-label={title} aria-live="polite" className={card}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-muted-foreground">{title}{request.timeoutMs !== null && <span className="ml-2 text-xs" aria-live="off">{words('Time left: {seconds}s', { seconds: remaining })}</span>}</p>
          <p data-el="tool-approval.plain" className="break-words text-base font-medium">{closing ? `${words(closing.loss)}.` : browser ? browserSentence(browser, words) : said ?? (plain ? words(plain.words, plain.vars) : name!.label)}</p>
          {said && plain && plain.words.endsWith('for good.') && <p data-el="tool-approval.warning" className="break-words">{words(plain.words, plain.vars)}</p>}
        </div>
        <button type="button" data-el="tool-approval.more" aria-label={words('More')} aria-expanded={more} onClick={() => setMoreOf(more ? null : request)}
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted sm:h-8 sm:w-8"><MoreHorizontal className="h-5 w-5" aria-hidden="true" /></button>
      </div>
      {browser && !answers.length && <BrowserQuestionBody ask={browser} words={words} credit={browser.credit && <BrowserCreditPriceDetails credit={browser.credit} words={words} />} />}
      {undescribed && <div>
        <p>{words('This app has no description for this tool yet. Check where the call goes and what it sends.')}</p>
        <p>{words('Called on: {server}', { server: request.serverName ?? name.server ?? words('not said') })}</p>
      </div>}
      {!browser && !closing && !plain && !said && summary && <p className="truncate text-muted-foreground" title={summary}>{summary}</p>}
      {open && exact}
      {/* The sentence names what is deleted; the command itself is one press away, right under it. */}
      {plain?.fold && exact && <details data-el="tool-approval.details"><summary className="flex min-h-8 w-fit cursor-pointer items-center text-link max-sm:min-h-11">{words('Details')}</summary>{exact}</details>}
      {unknown && <p role="alert">{words('This action has no name, so it cannot be allowed. Reject it and ask again.')}</p>}
      {elsewhere && <p data-el="tool-approval.on-the-computer">{words(inPhoneApp() ? FINGER_HELP_WORDS : 'This cannot be undone, so a page on a phone cannot allow it. Answer on the computer.')}</p>}
      {!elsewhere && request.fingerSaid === 'again' && <p data-el="tool-approval.finger-again" role="status">{words('The finger check did not count. Press «Do it» once more.')}</p>}
      {answers.length > 0 && <div data-el="tool-approval.answers" className="flex flex-col gap-2">
        {answers.map((option) => <Button key={option.optionId} className={`${press} h-auto min-h-9 justify-start whitespace-normal break-all text-left`} variant="outline" disabled={elsewhere}
          onClick={() => onChoose(request, 'allow_once', option.optionId)}>{option.name}</Button>)}
      </div>}
      <div className="flex gap-2 sm:justify-end">
        <Button className={`${press} flex-1 sm:flex-none`} variant="outline" onClick={() => onChoose(request, 'reject_once')}>{words("Don't do it")}</Button>
        {!answers.length && <Button className={`${press} flex-1 sm:flex-none`} disabled={unknown || elsewhere} onClick={() => { allowedOnce.current.add(request.toolCall.title); onChoose(request, 'allow_once'); }}>{words('Do it')}</Button>}
      </div>
      {more && <div data-el="tool-approval.rest" className="space-y-2 border-t border-border pt-2">
        {!open && !plain?.fold && exact && <><p className="text-xs text-muted-foreground">{words('Exactly what it does')}</p>{exact}</>}
        <div className="flex flex-wrap gap-2">
          {/* Every close that would lose something asks again, so «always» is not offered for it. */}
          {always && <Button className={press} variant="outline" disabled={unknown} onClick={() => onChoose(request, 'allow_always')}>{words(signIn || browser?.kind === 'site-open' ? 'Always for this site' : 'Always do this without asking')}</Button>}
          {onStop && <Button className={press} variant="outline" onClick={() => { onStop(); onCancel(request); }}>{words('Stop answer')}</Button>}
        </div>
      </div>}
    </section>
  );
}
