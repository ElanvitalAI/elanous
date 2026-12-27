'use client';

import { useEffect, useRef, useState } from 'react';
import { Mic } from 'lucide-react';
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

interface Recording {
  stop?: () => void;
  cancel?: () => void;
}

export function KoreanDictation({ disabled, onTranscript, onStart, label: customLabel, language = KOREAN }: KoreanDictationProps) {
  const daemon = useOptionalDaemon();
  const t = useWords();
  const [active, setActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [offerAlternatives, setOfferAlternatives] = useState(false);
  const recording = useRef<Recording | null>(null);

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
    setError(failure || (text.trim() ? '' : 'No speech recognized. Try again.'));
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
        finish(current, '', code === 'not-allowed' ? 'Microphone access was denied.' : unavailable);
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
      setError(installed ? 'Speech recognition is ready. Start dictation again.' : 'Could not install on-device speech recognition.');
    } catch {
      setError('Could not install on-device speech recognition.');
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
            finish(current, '', 'Cloud dictation failed. Check the daemon’s transcription settings and try again.');
          }
        })();
      };
      setBusy(false);
    } catch {
      finish(current, '', 'Could not start the microphone.');
    }
  }

  const label = active ? t('Stop dictation') : (customLabel ?? t('Dictate in Korean'));
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button type="button" size="icon" variant="ghost" aria-label={label} title={label}
        disabled={busy || (disabled && !active)} aria-pressed={active}
        onClick={() => recording.current ? recording.current.stop?.() : startLocal()}>
        <Mic className="h-4 w-4" />
      </Button>
      {error && <span role="status" className="text-xs">{error}</span>}
      {offerAlternatives && !active && (
        <>
          {resolveSpeechRecognition()?.install && (
            <Button type="button" size="sm" variant="outline" disabled={busy || disabled} onClick={() => void installKorean()}>
              Install speech recognition
            </Button>
          )}
          {daemon?.config.baseUrl && surfaceForwards(TRANSCRIBE_PATH) && (
            <Button type="button" size="sm" variant="outline" disabled={busy || disabled} onClick={() => void startCloud()}
              title="Sends microphone audio to the daemon’s configured transcription provider">
              Use cloud dictation
            </Button>
          )}
        </>
      )}
    </div>
  );
}
