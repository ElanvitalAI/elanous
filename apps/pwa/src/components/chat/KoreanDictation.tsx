'use client';

import { useEffect, useRef, useState } from 'react';
import { Mic, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { useWords } from '@/lib/screen-words';
import { surfaceForwards } from '@/lib/daemon-config';
import { resolveSpeechRecognition, startVoiceRecognition } from '@/lib/voice-intake';
import { startVoiceCapture } from '@/voice/voice-capture';
import { LOCAL_STT_MISSING } from '@/lib/chat-screen-gate';
import type { KoreanDictationProps } from './korean-dictation-contract';

const KOREAN = 'ko-KR';
const MAX_CAPTURE_BYTES = 16_000 * 2 * 60;
const TRANSCRIBE_PATH = '/v1/voice/transcribe';

const CLOUD_CHOICE = 'elanous.chat.dictation.cloud.v1';
/** The person chose cloud dictation once on this computer: the next press starts it at once. */
function cloudChosen(): boolean { try { return window.localStorage.getItem(CLOUD_CHOICE) === 'yes'; } catch { return false; } }
function rememberCloud(): void { try { window.localStorage.setItem(CLOUD_CHOICE, 'yes'); } catch { /* asked again next time */ } }

interface Recording {
  stop?: () => void;
  cancel?: () => void;
}

export function KoreanDictation({ disabled, onTranscript, onStart, label: customLabel, language = KOREAN, watch }: KoreanDictationProps) {
  const daemon = useOptionalDaemon();
  const t = useWords();
  const [active, setActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [offerAlternatives, setOfferAlternatives] = useState(false);
  const [installFailed, setInstallFailed] = useState(false);
  const recording = useRef<Recording | null>(null);
  const canUseCloud = !!daemon?.config.baseUrl && surfaceForwards(TRANSCRIBE_PATH);
  const canInstall = !installFailed && !!resolveSpeechRecognition()?.install;

  useEffect(() => () => {
    const current = recording.current;
    recording.current = null;
    current?.cancel?.();
  }, []);

  function finish(current: Recording, text: string, failure = '') {
    if (recording.current !== current) return;
    recording.current = null;
    setActive(false);
    setBusy(false);
    setError(failure || (text.trim() ? '' : t('No speech recognized. Try again.')));
    if (text.trim()) onTranscript(text.trim());
  }

  function startLocal() {
    onStart?.();
    const current: Recording = {};
    recording.current = current;
    setActive(true);
    setError('');
    setOfferAlternatives(false);
    const unavailable = t(LOCAL_STT_MISSING);
    const session = startVoiceRecognition({
      lang: language,
      localDictation: true,
      onEnd: (text) => finish(current, text),
      onError: ({ code }) => {
        if (recording.current !== current) return;
        setOfferAlternatives(true);
        finish(current, '', code === 'not-allowed' ? t('Microphone access was denied.') : unavailable);
      },
    });
    if (!session) {
      setOfferAlternatives(true);
      finish(current, '', unavailable);
      return;
    }
    current.stop = () => { void session.stop(); };
    current.cancel = () => { void session.abort(); };
  }

  async function installKorean() {
    const recognizer = resolveSpeechRecognition();
    if (!recognizer?.install) return;
    setBusy(true);
    try {
      const installed = await recognizer.install({ langs: [language], processLocally: true });
      if (installed) setOfferAlternatives(false);
      else setInstallFailed(true);
      setError(t(installed ? 'Speech recognition is ready. Start dictation again.' : 'Could not install on-device speech recognition.'));
    } catch {
      setInstallFailed(true);
      setError(t('Could not install on-device speech recognition.'));
    } finally {
      setBusy(false);
    }
  }

  async function startCloud() {
    if (!daemon) return;
    const client = daemon.client;
    onStart?.();
    const request = new AbortController();
    const current: Recording = { cancel: () => request.abort() };
    recording.current = current;
    setActive(true);
    setBusy(true);
    setError('');
    const chunks: ArrayBuffer[] = [];
    let bytes = 0;
    try {
      const capture = await startVoiceCapture({
        onFrame: (pcm) => {
          if (recording.current !== current || bytes >= MAX_CAPTURE_BYTES) return;
          chunks.push(Uint8Array.from(pcm).buffer);
          bytes += pcm.byteLength;
          if (bytes >= MAX_CAPTURE_BYTES) current.stop?.();
        },
      });
      if (recording.current !== current) {
        await capture.stop();
        return;
      }
      current.cancel = () => { request.abort(); void capture.stop(); };
      current.stop = () => {
        current.stop = undefined;
        setBusy(true);
        void (async () => {
          try {
            await capture.stop();
            if (!bytes || request.signal.aborted) {
              finish(current, '');
              return;
            }
            const body = new FormData();
            body.set('audio', new Blob(chunks), 'dictation.pcm');
            body.set('lang', language.split('-')[0] || 'ko');
            const result = await client.fetchJson<{ transcript: string }>(TRANSCRIBE_PATH, {
              method: 'POST', body, signal: request.signal,
            });
            finish(current, result.transcript);
          } catch {
            finish(current, '', t('Cloud dictation did not work. Check the speech service in Settings and try again.'));
          }
        })();
      };
      setBusy(false);
    } catch {
      finish(current, '', t('Could not start the microphone.'));
    }
  }

  const press = () => {
    if (recording.current) recording.current.stop?.();
    else if (canUseCloud && cloudChosen()) void startCloud();
    else startLocal();
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- told when the state changes, not at every drawing
  useEffect(() => { watch?.({ active, busy, failed: !!error, press }); }, [active, busy, error]);

  const label = active ? t('Stop dictation') : (customLabel ?? t('Dictate in Korean'));
  const showNotice = !!error || (offerAlternatives && !active);
  const dismiss = () => { setError(''); setOfferAlternatives(false); };
  return (
    <div data-elanous-dictation className={watch ? 'contents' : 'relative'} onKeyDown={(event) => { if (event.key === 'Escape' && showNotice) { event.stopPropagation(); dismiss(); } }}>
      <Button type="button" size="icon" variant="ghost" className="max-sm:size-11" aria-label={label} title={label}
        disabled={busy || (disabled && !active)} aria-pressed={active}
        onClick={press}>
        <Mic className="h-4 w-4" />
      </Button>
      {/* The notice floats over the conversation: it moves neither the box nor the buttons, and it can be closed. A small card that
          watches has its own row for it, so nothing in the card is covered. */}
      {showNotice && (
        <div data-elanous-dictation-notice className={watch ? 'order-last w-full rounded-xl border border-border p-3 text-sm' : 'absolute bottom-full left-0 z-30 mb-2 w-72 rounded-xl border border-border bg-card p-3 text-sm shadow-lg'}>
          <div className="flex items-start gap-2">
            {error && <span role="status" className="min-w-0 flex-1 leading-5">{error}</span>}
            <button type="button" aria-label={t('Close')} title={t('Close')} onClick={dismiss}
              className="ml-auto shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground">
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          {offerAlternatives && !active && (canUseCloud || canInstall) && (
            <div className="mt-2 flex flex-wrap gap-2">
              {canUseCloud && (
                <Button type="button" size="sm" variant="outline" disabled={busy || disabled} onClick={() => { rememberCloud(); void startCloud(); }}
                  title={t('Sends the recording to the speech service you set up')}>
                  {t('Use cloud dictation')}
                </Button>
              )}
              {canInstall && (
                <Button type="button" size="sm" variant="ghost" disabled={busy || disabled} onClick={() => void installKorean()}>
                  {t('Install speech recognition')}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
