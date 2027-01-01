// «Stop» for an answer that comes over the request (no chat line). The screen and the request end separately: the screen never waits longer than
// two seconds, while the request stays open until the service has named the chat, because only then can it be told to stop.

/** What became of the request: the service named the chat · it ended or said no by itself · the connection broke before anybody knew. */
export type Began = { readonly id: string } | 'ended' | 'lost';
export interface StoppedAnswer {
  readonly began: Promise<Began>;
  /** Tell the service to stop the answer in this chat. */
  send(id: string): Promise<unknown>;
  endScreen(): void;
  endRequest(): void;
  /** The answer may go on at the service. Said once at most. */
  tell(): void;
}
const SCREEN_MS = 2_000; // not-policy: how long a person waits for a press
const TELL_MS = 15_000; // not-policy: a slow service has answered by then

export async function stopAnswer(answer: StoppedAnswer, { screenMs = SCREEN_MS, tellMs = TELL_MS } = {}): Promise<void> {
  let told = false;
  const tell = (): void => { if (!told) { told = true; answer.tell(); } };
  const screen = setTimeout(() => answer.endScreen(), screenMs); // wait-reason: the service may take the stop within this time, and then both end together
  const late = setTimeout(tell, tellMs); // wait-reason: nothing was heard from the service
  try {
    const began = await answer.began;
    if (began === 'lost') tell();
    else if (began !== 'ended') await answer.send(began.id);
  } catch (error) {
    // «no-active-prompt»: the answer had ended by itself.
    if ((error as Error | undefined)?.message !== 'no-active-prompt') tell();
  } finally {
    clearTimeout(screen); clearTimeout(late);
    answer.endScreen();
    answer.endRequest();
  }
}

/** The answer, or the stop of the screen, whichever comes first. `pressed`: «Stop» was pressed; any other end closes the request, which says so itself. */
export function untilStopped<T>(answer: Promise<T>, screen: AbortSignal, pressed: () => boolean): Promise<T> {
  return new Promise((done, fail) => {
    const stop = (): void => { if (pressed()) fail(screen.reason ?? new Error('stopped')); };
    if (screen.aborted) stop(); else screen.addEventListener('abort', stop, { once: true });
    answer.then(done, fail);
  });
}
