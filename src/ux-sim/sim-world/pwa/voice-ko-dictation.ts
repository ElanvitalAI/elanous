import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { createVoiceRestHandler } from '../../../voice/voice-rest-handler.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
interface ReactRuntime {
  createElement(type: unknown, props?: Record<string, unknown> | null, ...children: unknown[]): unknown;
  act(action: () => Promise<void>): Promise<void>;
}
interface DomRuntime {
  createRoot(container: Element): { render(node: unknown): void; unmount(): void };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VOICE-KO-DICTATION',
  title: 'Dictate a Korean instruction into the shared chat draft and send it explicitly',
  async run({ recorder }) {
    const dom = new JSDOM('<div id="root"></div>', { url: 'https://pwa.test/app/chat/' });
    const win = dom.window;
    const doc = win.document;
    const spoken = '릴리스 노트를 검토해 주세요';
    const edited = `${spoken}.`;
    const submitted: string[] = [];
    let recognition: SyntheticRecognition | undefined;
    let sendPcm: ((event: { data: ArrayBuffer }) => void) | null = null;
    let releasedMic = false;
    let receivedKoreanPcm = false;
    const cloudText = '다음 작업을 준비해 주세요';
    const rest = createVoiceRestHandler({
      getSttProvider: async () => ({
        id: 'whisper-cpp',
        async transcribeBatch(pcm, options) {
          receivedKoreanPcm = pcm.length === 640 && options?.language === 'ko';
          return { text: cloudText };
        },
      }),
    });
    class SyntheticRecognition {
      lang = '';
      processLocally = false;
      onresult?: (event: unknown) => void;
      onerror?: (event: { error: string; message: string }) => void;
      onend?: () => void;
      start() { recognition = this; }
      stop() { this.onend?.(); }
      abort() { this.onend?.(); }
    }

    const audioNode = { connect() {}, disconnect() {} };
    class SyntheticAudioContext {
      audioWorklet = { async addModule() {} };
      createMediaStreamSource() { return audioNode; }
      createGain() { return { ...audioNode, gain: { value: 0 } }; }
      async close() {}
    }
    class SyntheticWorklet {
      port = { set onmessage(send: (event: { data: ArrayBuffer }) => void) { sendPcm = send; } };
      disconnect() {}
    }
    const globals = { window: win, document: doc, localStorage: win.localStorage,
      HTMLElement: win.HTMLElement, Element: win.Element, SpeechRecognition: SyntheticRecognition,
      AudioContext: SyntheticAudioContext, AudioWorkletNode: SyntheticWorklet,
      navigator: { userAgent: win.navigator.userAgent, mediaDevices: { async getUserMedia() {
        return { getTracks: () => [{ stop() { releasedMic = true; } }] };
      } } },
      fetch: async (url: string, init?: RequestInit) => {
        if (new URL(url).pathname !== '/v1/voice/transcribe') return new Response(null, { status: 404 });
        return rest.handleTranscribe(new Request(url, init));
      },
      IS_REACT_ACT_ENVIRONMENT: true };
    const originals = Object.getOwnPropertyDescriptors(globalThis);
    for (const [key, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    let unmount: (() => Promise<void>) | undefined;
    try {
      const { createElement, act } = requirePwa('react') as ReactRuntime;
      const { createRoot } = requirePwa('react-dom/client') as DomRuntime;
      const composerModule = '../../../../apps/pwa/src/components/chat/ChatInput.tsx';
      const providerModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
      const clientModule = '../../../../apps/pwa/src/lib/daemon-client.ts';
      const { ChatInput } = await import(composerModule);
      const { DaemonContext } = await import(providerModule);
      const { DaemonClient } = await import(clientModule);
      const root = createRoot(doc.getElementById('root')!);
      unmount = () => act(async () => { root.unmount(); });
      const config = { baseUrl: win.location.origin, token: '', provider: '' };
      const daemon = { client: new DaemonClient(config), config, sessionId: 'sim-chat' };
      await act(async () => {
        root.render(createElement(DaemonContext.Provider, { value: daemon },
          createElement(ChatInput, { onSubmit: (text: string) => submitted.push(text) })));
      });
      const click = (label: string) => act(async () => {
        doc.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)?.click();
      });
      await click('Dictate in Korean');
      await act(async () => {
        recognition?.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: spoken } }] });
        recognition?.onend?.();
      });
      const input = doc.querySelector('textarea');
      const draft = input?.value === spoken && submitted.length === 0;
      if (input) await act(async () => {
        Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value')?.set?.call(input, `엘라누스 ${edited}`); // dictation sends only when addressed (#49601 «gate voice actions by addressee»); the wake word is stripped
        input.dispatchEvent(new win.Event('input', { bubbles: true }));
      });
      await click('Send');
      const explicitSend = submitted.length === 1 && submitted[0] === edited;
      await click('Dictate in Korean');
      await act(async () => {
        recognition?.onerror?.({ error: 'language-not-supported', message: '' });
        recognition?.onend?.();
      });
      const stayedLocal = sendPcm === null && !receivedKoreanPcm;
      await act(async () => {
        [...doc.querySelectorAll('button')].find((button) => button.textContent === 'Use cloud dictation')?.click();
      });
      await act(async () => { (sendPcm as ((event: { data: ArrayBuffer }) => void) | null)?.({ data: new ArrayBuffer(640) }); });
      await click('Stop dictation');
      const observed = {
        koreanLocalRecognition: recognition?.lang === 'ko-KR' && recognition.processLocally,
        draft,
        explicitSend,
        explicitCloudFallback: stayedLocal && receivedKoreanPcm && releasedMic && input?.value === cloudText
          && submitted.length === 1,
      };
      recorder.event('pwa.voice-ko-dictation.done-when', observed);
      return Object.values(observed).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
    } finally {
      await unmount?.();
      win.close();
      for (const key of Object.keys(globals)) {
        if (originals[key]) Object.defineProperty(globalThis, key, originals[key]);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  },
}];
