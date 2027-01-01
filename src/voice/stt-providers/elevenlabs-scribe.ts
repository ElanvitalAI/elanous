// ElevenLabs Scribe: a whole sentence of 16 kHz mono PCM to text, with the language it was spoken in.
import { llmNetworkFetch } from '../../session-runtime/llm-call-gateway.js';
import type { ElevenLabsScribeConfig, STTOpts, STTProvider, STTResult } from '../stt-provider.js';
import { wrapPcmInWav } from './openai-whisper.js';

const DEFAULT_MODEL_ID = 'scribe_v2';

export class ElevenLabsScribeProvider implements STTProvider {
  readonly id = 'elevenlabs-scribe' as const;
  private readonly apiKey: string;
  private readonly baseUrl = (process.env.ELEVENLABS_BASE_URL?.trim() || 'https://api.elevenlabs.io').replace(/\/+$/u, '');
  constructor(cfg: ElevenLabsScribeConfig) {
    const apiKey = cfg.apiKey ?? process.env.ELEVENLABS_API_KEY ?? '';
    if (!apiKey) throw new Error('ElevenLabs API key not provided (ELEVENLABS_API_KEY).');
    this.apiKey = apiKey;
  }

  async transcribeBatch(audio: Buffer, opts: STTOpts = {}): Promise<STTResult> {
    const body = new FormData();
    body.set('model_id', DEFAULT_MODEL_ID);
    body.set('file', new Blob([new Uint8Array(wrapPcmInWav(audio, { sampleRate: 16_000, channels: 1, bitsPerSample: 16 }))], { type: 'audio/wav' }), 'speech.wav');
    body.set('tag_audio_events', 'false');
    if (opts.language) body.set('language_code', opts.language);
    const response = await llmNetworkFetch(`${this.baseUrl}/v1/speech-to-text`, { method: 'POST', headers: { 'xi-api-key': this.apiKey }, body },
      { provider: 'elevenlabs', model: DEFAULT_MODEL_ID, role: 'aux', requestedBy: 'voice-stt' });
    if (!response.ok) {
      const why = (await response.text().catch(() => '')).slice(0, 200);
      throw new Error(`ElevenLabs STT error: ${response.status} ${why}`);
    }
    const said = await response.json() as { text?: string; language_code?: string };
    return { text: said.text ?? '', ...(said.language_code ? { language: said.language_code } : {}), durationMs: Math.round(audio.byteLength / 32) };
  }
}
