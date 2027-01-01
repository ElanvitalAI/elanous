'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Pencil } from 'lucide-react';
import { ScrollArea } from '@/components/ui/scroll-area';
import { ChatMessageView } from './ChatMessage';
import { SharedAsks } from '@/components/share/SharedAsks';
import { WorkingLine } from './TurnWork';
import { quietTurns, workingNow } from '@/lib/chat-quiet-steps';
import { DeviceConnectCard, useAuthRequired } from './DeviceConnectCard';
import type { ChatMessage } from '@/lib/chat-runtime';
import { hqOutsideNow } from '@/lib/hq-outside-rules';
import { useWords } from '@/lib/screen-words';
import {
  createStickState, findScrollViewport, followBehavior, isScrollIntentKey, onUserScroll,
  shouldFollowOnGrowth, shouldShowJumpToBottom, USER_SCROLL_INTENT_EVENTS, type StickState,
} from '@/lib/chat-autoscroll';
import { saidOf, useReadPlace, type Reading } from '@/lib/use-read-place';

interface Props {
  messages: ChatMessage[];
  pending: boolean;
  /** A question or a permission waits for the person: the working line says so. */
  waitingForPerson?: boolean;
  /** The bot an empty conversation was begun for: it says whose it is before the first word. */
  bot?: { name: string; about: string } | null;
  mobileSimple?: boolean;
  onWeaveDraft?: (messageId: string, choice: import('../../../../../src/graph-v2/author/chat-weave-types').WeaveCardChoice, draft: import('../../../../../src/graph-v2/author/chat-weave-types').WeaveDraftCard) => void;
  onContinue?: (message: ChatMessage) => void;
  /** Asks the question of a failed answer once more. */
  onAskAgain?: (question: string) => void;
  onBackToMessage?: (index: number) => void;
  onNextStep?: (text: string) => void;
  /** Where the person stopped in this chat. Without it a chat opens at its end and keeps no place. */
  reading?: Reading;
}

/** Only a final, explicitly labelled list is offered as actions; leave the answer itself untouched. */
function nextSteps(text: string): string[] {
  const match = text.match(/(?:^|\n)#{1,6}\s+Next steps\s*\n((?:\s*[-*]\s+[^\n]+\n?){1,3})\s*$/i);
  return match ? match[1]!.trim().split('\n').map((line) => line.replace(/^\s*[-*]\s+/, '').trim()).filter(Boolean) : [];
}

/** Space between the last line and the message box (the box is below this list, it never lies over it).
 *  CHAT-INPUT-ALWAYS-IN-VIEW: with 96 px the last answer was out of view beside a terminal, where the list is about 110 px high. */
const COMPOSER_CLEARANCE = 'pb-6';

/** The question whose answer, the last thing in the talk, failed. One with a picture is not sent again without it. */
function questionToAskAgain(messages: readonly ChatMessage[]): string | null {
  const said = messages.filter((m) => m.role !== 'meta');
  const last = said.at(-1);
  if (last?.role !== 'assistant' || !last.incomplete || last.streaming || last.halfAnswer || last.meta?.stopReason === 'aborted' || last.meta?.stopReason === 'cancelled') return null;
  const question = said.filter((m) => m.role === 'user').pop();
  return question && !question.blocks?.length && question.text.trim() && !/^\[\+\d+ image/.test(question.text) ? question.text : null;
}

export function ChatHistory({ messages, pending, waitingForPerson = false, bot, mobileSimple = false, onWeaveDraft, onContinue, onAskAgain, onBackToMessage, onNextStep, reading }: Props) {
  const t = useWords();
  const endRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const authRequired = useAuthRequired();

  // ⛔⭐⭐ **「자라는 것」을 따라간다 — 「늘어나는 것」만이 아니라.**
  //
  //  📏 초판은 `[messages.length, pending]` 에만 반응했다. 그래서 마지막 메시지가
  //    스트리밍으로 «자라는» 동안 화면이 그대로 있고 새 줄이 컴포저 뒤로 숨었다
  //    (대표 2026-08-21: *"스크롤이 답답하고 하단 작업이 가려진다"*).
  //  ⇒ `ResizeObserver` 로 내용 높이 변화를 직접 본다.
  //  ⛔ 그리고 «무조건» 따라가지 않는다 — 위로 올려 읽는 사람을 낚아채지 않는다(`shouldFollow`).
  const [detached, setDetached] = useState(false);
  const stickRef = useRef<StickState>(createStickState());
  const userJustSentRef = useRef(false);
  const lastCountRef = useRef(messages.length);
  const firstNew = useReadPlace({ reading, messages, pending, frame: viewportRef, stick: stickRef, moved: () => { lastCountRef.current = messages.length; } });
  const saidNumber = new Map(saidOf(messages).map((m, n) => [m.id, n]));
  useEffect(() => {
    // The place for the answer often comes in the same step as the person's words. Who sends goes to the end and stays with the answer.
    if (messages.slice(lastCountRef.current).some((m) => m.role === 'user')) {
      userJustSentRef.current = true;
      stickRef.current = { stuck: true };
    }
    lastCountRef.current = messages.length;
  }, [messages]);

  useEffect(() => {
    const root = findScrollViewport(viewportRef.current);
    const content = endRef.current?.parentElement;
    if (!root || !content) return;

    // ⛔⭐⭐ **선언이 «앞»이어야 한다** — `follow(false)` 가 아래에서 바로 불리므로
    //   이 `let` 이 뒤에 있으면 TDZ 로 «죽는다»(타입 검사로는 안 잡힌다 · 실제로 한 번 그랬다).
    let pointerDragging = false;

    const follow = (streaming: boolean): void => {
      // ⛔⭐ 사람이 «누르고 있는 동안»은 따라가지 않는다 — 스크롤바를 잡고 있는데 화면이
      //   튀면 조작 자체가 불가능하다. 손을 떼면 `endPointerDrag` 가 최종 위치로 확정한다.
      if (pointerDragging) return;
      const geometry = {
        scrollTop: root.scrollTop,
        scrollHeight: root.scrollHeight,
        clientHeight: root.clientHeight,
      };
      setDetached(shouldShowJumpToBottom(geometry));
      // ⛔ 「지금 거리」가 아니라 «사람이 마지막에 정한 붙어 있음»으로 판단한다.
      //   성장 자체가 거리를 벌리므로, 지금 재면 바닥에 있던 사람도 못 따라간다.
      if (!shouldFollowOnGrowth(stickRef.current, userJustSentRef.current)) return;
      userJustSentRef.current = false;
      // ⛔ 센티넬(`endRef`)로 `scrollIntoView` 하면 «그 아래 패딩만큼» 늘 빈 채로 멈춘다
      //   (하단 여백 96px 을 두었으므로 항상 96px 이 남는다). 그래서 컨테이너를 «진짜 끝»으로 민다.
      root.scrollTo({ top: root.scrollHeight, behavior: followBehavior(streaming) });
    };

    follow(false);

    const geometry = () => ({
      scrollTop: root.scrollTop, scrollHeight: root.scrollHeight, clientHeight: root.clientHeight,
    });

    // ⛔⭐⭐⭐ **`scroll` 은 「버튼을 띄울까」만 정한다 — 「붙어 있음」은 «건드리지 않는다».**
    //
    //  📏 2026-08-22(대표 *"스크롤링 하단으로 내리기가 작동이 잘 안 된다"*): 초판은 여기서
    //  `onUserScroll` 을 불렀다. ⇒ ***프로그램 스크롤도 `scroll` 을 낸다.***
    //  「맨 아래로」가 `smooth` 로 내려가는 «동안» 중간 위치들이 흘러들어
    //  ***방금 `true` 로 되돌린 `stuck` 이 곧바로 `false` 가 됐고***, 마운트의 `follow(false)` 도
    //  `smooth` 라 ***자동 따라가기가 처음부터 죽었다.***
    //  ⇒ 🔑 위치만 보는 이 갱신은 «안전»하다(상태를 안 바꾼다).
    // ⛔⭐⭐ **스크롤바 드래그는 «한 순간»이 아니라 «구간»이다** — 무인 리뷰 must-fix(PR #11311):
    //   *"`pointerdown` 뒤 RAF 는 썸이 실제로 이동하기 «전»에 측정되며, 이후 drag 의 `scroll` 은
    //   버튼만 갱신하므로 `stickRef` 가 갱신되지 않는다."* ⇒ ***스크롤바로 위로 읽어도 낚아채진다.***
    //   ⛔📏 1차 수렴은 「그 구간의 `scroll` 을 사람으로 친다」였고 리뷰가 **다시** 짚었다 —
    //     *"일반 클릭·텍스트 선택 중 도는 프로그램 smooth 스크롤도 사람으로 오판한다."*
    //   🔑 ⇒ 그래서 구간이 하는 일을 ***「판정」에서 「멈춤」으로*** 바꿨다:
    //     누르는 동안 **따라가기를 멈추고**(`follow` 첫 줄) 「붙어 있음」은 «안 건드린다».
    //     손을 뗄 때 «최종 위치»로 **한 번** 확정한다 ⇒ 일반 클릭이면 위치가 그대로라 오판이 없다.
    let pendingFrame: number | null = null;

    const measureAsUser = (): void => {
      const g = geometry();
      stickRef.current = onUserScroll(stickRef.current, g);
      setDetached(shouldShowJumpToBottom(g));
    };

    const handleScrollPosition = (): void => {
      // ⛔⭐ 드래그 «중»에도 「붙어 있음」을 «안 바꾼다» — 무인 리뷰 must-fix 2차(PR #11311):
      //   *"`pointerdown` 을 뷰포트 «내부의 모든 클릭»에 대해 켜므로, 일반 클릭·텍스트 선택 중
      //   진행되는 프로그램 smooth 스크롤도 사람으로 오판한다."*
      //   🔑 ⇒ 드래그는 «구간»이되, 그 구간에서 하는 일은 ***「판정」이 아니라 「멈춤」***이다.
      //     손을 뗄 때 «최종 위치»로 «한 번» 확정한다(`endPointerDrag`).
      setDetached(shouldShowJumpToBottom(geometry()));
    };

    // ⭐⭐ 「붙어 있음」은 ***사람의 입력***으로만 바뀐다 — 프로그램 스크롤은 입력을 내지 않으므로
    //   원리상 오판될 수 없다. ⚠️ 입력 «직후»엔 아직 안 움직였으므로 다음 프레임에 잰다.
    const handleUserIntent = (e: Event): void => {
      if (e.type === 'keydown' && !isScrollIntentKey((e as KeyboardEvent).key)) return;
      if (e.type === 'pointerdown') {
        // ⭐ 누르고 있는 «구간» — 이 동안 자동 따라가기를 멈춘다(사람이 조작 중이다).
        //   ⛔ 여기서 「붙어 있음」을 판정하지 «않는다» — 아직 안 움직였고,
        //     일반 클릭인지 스크롤바 드래그인지 이 시점엔 알 수 없다.
        pointerDragging = true;
        // ⛔⭐⭐⭐ **진행 중이던 프로그램 `smooth` 스크롤을 «여기서 멈춘다»** —
        //   무인 리뷰 must-fix 3차(PR #11311): *"이미 진행 중인 smooth 스크롤 중 콘텐츠를
        //   클릭했다가 `pointerup` 하면 «중간 프로그램 위치»를 확정해 `stuck=false` 로 오판한다."*
        //   🔑 누른 «그 순간»의 자리에 못 박으면, 그 뒤의 위치 변화는 ***사람의 것뿐***이다.
        //     ⇒ 「일반 클릭은 오판 불가」가 «그제서야» 참이 된다.
        root.scrollTo({ top: root.scrollTop, behavior: 'auto' });
        return;
      }
      if (typeof requestAnimationFrame === 'function') {
        // ⭐ 예약한 프레임은 cleanup 에서 «취소»한다 — 안 하면 언마운트 뒤 옛 뷰포트를 재서
        //   상태를 흔든다(무인 리뷰 should-fix).
        if (pendingFrame !== null) cancelAnimationFrame(pendingFrame);
        pendingFrame = requestAnimationFrame(() => { pendingFrame = null; measureAsUser(); });
      } else {
        measureAsUser();
      }
    };
    const endPointerDrag = (): void => {
      if (!pointerDragging) return;
      pointerDragging = false;
      // ⭐ 손을 뗀 «최종» 위치로 «한 번» 확정한다.
      //   ⛔ 일반 클릭이면 위치가 그대로이므로 판정도 그대로다 — 오판이 없다.
      measureAsUser();
    };

    root.addEventListener('scroll', handleScrollPosition, { passive: true });
    // ⛔⭐⭐⭐ **`pointerdown` 은 «감싸는 쪽»에 건다** — 무인 리뷰 must-fix 3차(PR #11311):
    //   *"Radix `ScrollArea` 의 스크롤바/썸은 Viewport 밖의 «sibling» 이므로 `root` 에만 걸면
    //   스크롤바 드래그 시작을 «받지 못한다»."* ⇒ 그러면 드래그 중 follow 가 사람을 바닥으로 끈다.
    //   📏 그리고 ***내 라이브 실험이 그것을 못 잡았다*** — 뷰포트에 이벤트를 «직접 쏴서»
    //     진짜 스크롤바 경로를 한 번도 안 거쳤다(리뷰가 「Goodhart」라 부른 그것).
    //   ⇒ 🔑 wrapper(`viewportRef.current`)는 뷰포트 ⊕ 스크롤바를 «둘 다» 품는다.
    const intentRoot: HTMLElement = viewportRef.current ?? root;
    for (const type of USER_SCROLL_INTENT_EVENTS) {
      // ⭐ 휠·터치는 뷰포트에서 나지만 wrapper 로 «버블»한다 — 한 곳에 걸면 둘 다 받는다.
      intentRoot.addEventListener(type, handleUserIntent, { passive: true });
    }
    // ⚠️ 손을 떼는 것은 뷰포트 «밖»에서도 일어난다(드래그 중 커서가 벗어난다) ⇒ window 에 건다.
    const win = typeof window !== 'undefined' ? window : null;
    win?.addEventListener('pointerup', endPointerDrag, { passive: true });
    win?.addEventListener('pointercancel', endPointerDrag, { passive: true });

    const detach = (): void => {
      if (pendingFrame !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(pendingFrame);
        pendingFrame = null;
      }
      root.removeEventListener('scroll', handleScrollPosition);
      for (const type of USER_SCROLL_INTENT_EVENTS) intentRoot.removeEventListener(type, handleUserIntent);
      win?.removeEventListener('pointerup', endPointerDrag);
      win?.removeEventListener('pointercancel', endPointerDrag);
    };
    if (typeof ResizeObserver === 'undefined') return detach;
    const ro = new ResizeObserver(() => { follow(true); });
    ro.observe(content);
    ro.observe(root); // a question card takes its room from here: the last lines must stay above it
    return () => { ro.disconnect(); detach(); };
  }, [messages.length, pending]);

  // ⛔⭐ 훅은 «조기 반환 앞»에 둔다. 2026-08-21: 이 `useCallback` 을 아래(빈 대화 반환 뒤)에
  //   두었더니 렌더마다 훅 수가 달라져 ***PWA 가 통째로 죽었다***
  //   (`Application error: a client-side exception has occurred`).
  //   ⚠️ 이 저장소엔 리액트 시험 도구가 «없어» 시험으로는 원리상 못 잡는다 — 실물이 잡았다.
  const jumpToBottom = useCallback(() => {
    const root = findScrollViewport(viewportRef.current);
    // ⭐ 눌렀다는 것은 「다시 따라와라」는 의도다 — 상태를 «붙임»으로 되돌린다.
    stickRef.current = { stuck: true };
    root?.scrollTo({ top: root.scrollHeight, behavior: 'smooth' });
  }, []);

  if (messages.length === 0 && !pending) {
    // A device that is not connected sees one card that says how to connect, not the usual prompt.
    if (authRequired) {
      return <div className="flex flex-1 flex-col items-center justify-center p-6"><DeviceConnectCard /></div>;
    }
    return (
      // In a low window this gives way to the goal card below it (it scrolls) instead of lying under the card's words.
      <div data-elanous-chat-empty className="flex min-h-0 flex-1 flex-col items-center gap-2 overflow-y-auto p-8 text-center text-sm text-muted-foreground [justify-content:safe_center]">
        {/* The Elanous app icon — the same artwork the mobile app ships (DESKTOP-THEME-BRAND-POLISH). */}
        <img src="/app/icons/elanous-192.png" alt="" width={48} height={48} className="mb-2 h-12 w-12 rounded-xl" />
        <p className="text-lg font-semibold tracking-tight text-foreground">{t(bot ? 'Tell {name} what you need' : 'What should we work on?', { name: bot?.name ?? '' })}</p>
        {bot ? <p data-elanous-chat-bot className="text-xs">{bot.about}</p> : <p className="text-xs">{t('Say what you want in your own words.')}{!hqOutsideNow() && <span data-elanous-web-only> {t('For a list of commands, type :help.')}</span>}</p>}
      </div>
    );
  }

  // «Go on» belongs to the answer the chat stopped at: once anything was said after it, pressing again would ask the same twice.
  const lastSaid = messages.filter((m) => m.role !== 'meta').at(-1)?.id;

  const failedQuestion = questionToAskAgain(messages);

  const working = workingNow(messages, pending, waitingForPerson);

  return (
    <div ref={viewportRef} data-elanous-chat-history className="relative flex-1 min-h-0">
      {/* Pinned over the history (not inside the scroll): seen wherever the reader is scrolled. */}
      {authRequired && <div className="absolute inset-x-0 top-0 z-10 px-4 py-2"><DeviceConnectCard /></div>}
      <ScrollArea className="h-full">
        <div className={`flex flex-col gap-1 pt-2 ${COMPOSER_CLEARANCE}`}>
          {quietTurns(messages).map(({ message: m, turn }, index) => (
            // A step that says nothing takes no height, not even the gap.
            <div key={m.id} data-elanous-said={saidNumber.get(m.id)} className="group/said empty:hidden">
              {firstNew !== null && saidNumber.get(m.id) === firstNew && <p data-elanous-new-from-here className="flex h-6 items-center gap-3 px-4 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">{t('New from here')}</p>}
              <ChatMessageView message={m} turn={turn} mobileSimple={mobileSimple} minimal onWeaveDraft={onWeaveDraft ? (choice, draft) => onWeaveDraft(m.id, choice, draft) : undefined} onContinue={onContinue && !pending && m.id === lastSaid ? () => onContinue(m) : undefined}
                onAskAgain={onAskAgain && !pending && m.id === lastSaid && failedQuestion ? () => onAskAgain(failedQuestion) : undefined} onStopSummary={onNextStep && !pending && m.id === lastSaid ? onNextStep : undefined}
                /* Beside the bubble, in the room that is empty anyway: a row of its own under it left a gap above every answer. */
                beside={m.role === 'user' && onBackToMessage ? <button type="button" disabled={pending} onClick={() => onBackToMessage(index)} title={t('Edit and restart from here')} aria-label={t('Edit and restart from here')} data-elanous-edit-from-here
                className="flex h-6 w-6 shrink-0 self-end items-center justify-center rounded text-muted-foreground opacity-0 hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover/said:opacity-100 disabled:invisible [@media(hover:none)]:opacity-70"><Pencil className="h-3.5 w-3.5" aria-hidden="true" /></button> : undefined} />
              {m.role === 'user' && m.id === lastSaid && !pending && onNextStep && <SharedAsks text={m.text} onSay={onNextStep} />}
              {m.role === 'assistant' && m.id === lastSaid && !pending && !m.streaming && onNextStep && <div className="flex flex-wrap gap-2 px-4" data-elanous-next-steps>
                {nextSteps(m.text).map((step, i) => <button key={i} type="button" className="rounded border px-3 py-1 text-sm" onClick={() => onNextStep(step)}>{step}</button>)}
              </div>}
            </div>
          ))}
          {working && <WorkingLine now={working} />}
          <div ref={endRef} />
        </div>
      </ScrollArea>
      {/* ⛔⭐ 「맨 아래로」 — 한 번 위로 올라가면 «다시 내려올 수단»이 없어서 답답했다
          (대표 2026-08-21). 떨어졌을 때만 뜬다. */}
      {detached && (
        <button
          type="button"
          onClick={jumpToBottom}
          data-elanous-jump-to-bottom="true"
          className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-border bg-card/95 px-3 py-1.5 text-xs shadow-lg backdrop-blur transition-colors hover:bg-accent"
        >
          {t('To the end')} ↓
        </button>
      )}
    </div>
  );
}
