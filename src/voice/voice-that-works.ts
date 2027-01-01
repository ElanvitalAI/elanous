// A service is «set up» when its key is there, and still answers 401 when the key was withdrawn (2026-12-28: a dead OpenAI key silenced
// a computer that also had a good ElevenLabs one). So the next service is asked when one fails, and the one that answered is asked first.
import { debug } from '../debug/log.js';
import { createSTTProvider, type STTOpts, type STTProvider, type STTProviderId } from './stt-provider.js';
import { createTTSProvider, type TTSProvider, type TTSResult } from './tts/tts-provider.js';

type Maker<Service> = () => Promise<Service | null>;

export function firstThatWorks<Service extends { readonly id: string }>(what: string, makers: readonly Maker<Service>[]) {
  let good = 0;
  return async <Answer>(use: (service: Service) => Promise<Answer>): Promise<{ readonly answer: Answer; readonly id: Service['id'] } | null> => {
    let last: unknown = null;
    const order = [good, ...makers.keys()].filter((one, i, all) => all.indexOf(one) === i);
    for (const at of order) {
      const service = await makers[at]!().catch(() => null);
      if (!service) continue;
      try {
        const answer = await use(service);
        good = at;
        return { answer, id: service.id };
      } catch (error) {
        last = error;
        debug.log('voice', `${what}.next-service`, { failed: service.id, error: String(error).slice(0, 160) }, { level: 'warn' });
      }
    }
    if (last) throw last;
    return null;
  };
}

function once<Service>(make: Maker<Service>): Maker<Service> {
  let made: Promise<Service | null> | undefined;
  return () => (made ??= make().catch(() => null));
}
const hasElevenLabs = (): boolean => !!process.env.ELEVENLABS_API_KEY?.trim();

/** Speech to text: the service of the settings, then ElevenLabs when its key is here. */
export function sttThatWorks(chosen: Maker<STTProvider>): Maker<STTProvider> {
  const eleven = once<STTProvider>(async () => (hasElevenLabs() ? createSTTProvider({ id: 'elevenlabs-scribe' }) : null));
  const ask = firstThatWorks<STTProvider>('stt', [chosen, eleven]);
  return async () => {
    const first = await chosen().catch(() => null) ?? await eleven();
    if (!first) return null;
    let id: STTProviderId = first.id;
    return {
      get id() { return id; },
      async transcribeBatch(audio: Buffer, opts?: STTOpts) {
        const got = await ask((service) => service.transcribeBatch(audio, opts));
        if (!got) throw new Error('no speech service');
        id = got.id;
        return got.answer;
      },
    };
  };
}

/** Text to speech: the service of the settings, then ElevenLabs when its key is here; null = none, the page uses the voice of the device. */
export function ttsThatWorks(chosen: Maker<TTSProvider>): (text: string, language?: string) => Promise<TTSResult | null> {
  const eleven = once<TTSProvider>(async () => (hasElevenLabs() ? createTTSProvider({ id: 'elevenlabs-tts' }) : null));
  const ask = firstThatWorks<TTSProvider>('tts', [chosen, eleven]);
  return async (text, language) => {
    const got = await ask((service) => service.synthesizeBatch(text, language ? { language } : undefined)).catch(() => null);
    return got?.answer ?? null;
  };
}
