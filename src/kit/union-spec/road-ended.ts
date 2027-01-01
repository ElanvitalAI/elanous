import { looksLikeCreditRefusal, classCreditTurnNotice, classNoticeLocale } from '../compute-grant/class-ended.js';
import type { PatternPorts } from './run.js';

/** Only exceptions from the member launch door are considered: tool results and member
 * text are untrusted observations and may themselves contain an unrelated HTTP 403. */
export function roadEnded(ports: PatternPorts, question: string) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (ports.signal?.aborted) stop();
  else ports.signal?.addEventListener('abort', stop, { once: true });
  let failure: string | undefined;
  const launch: PatternPorts['launch'] = async (request, signal, lifecycle) => {
    if (controller.signal.aborted || signal?.aborted) return { ok: false, output: '' };
    const combined = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    try { return await ports.launch(request, combined, lifecycle); }
    catch (error) {
      const message = `${String((error as { status?: unknown } | null)?.status ?? '')} ${error instanceof Error ? `${error.name} ${error.message}` : String(error)}`;
      if (!combined.aborted && looksLikeCreditRefusal(message)) { failure = message; controller.abort(); }
      throw error;
    }
  };
  return {
    launch, signal: controller.signal,
    get ended() { return failure !== undefined; },
    async notice() {
      if (!failure) return null;
      const locale = classNoticeLocale(question, process.env, Intl.DateTimeFormat().resolvedOptions().locale);
      return (ports.creditNotice ?? classCreditTurnNotice)(failure, locale).catch(() => null);
    },
    dispose() { ports.signal?.removeEventListener('abort', stop); },
  };
}
