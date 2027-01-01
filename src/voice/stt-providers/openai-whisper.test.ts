import { afterEach, expect, test } from 'bun:test';
import { handleAudioStt } from '../../nexus/api/audio-stt.js';
import { OpenAIWhisperProvider } from './openai-whisper.js';

/** A played speech service: live models refuse a file, as the real one does. */
const sent: FormData[] = [];
const service = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: async req => {
  const form = await req.formData(); sent.push(form);
  return /realtime/.test(String(form.get('model'))) ? new Response('Invalid URL', { status: 404 }) : Response.json({ text: '오늘 할 일을 정리해 줘.' });
} });
const baseUrl = `http://127.0.0.1:${service.port}`;
afterEach(() => { sent.length = 0; });

test('a file asked for with a live model is read by the model for files', async () => {
  const provider = new OpenAIWhisperProvider({ id: 'openai-whisper', apiKey: 'played', model: 'gpt-realtime-whisper', baseUrl });
  expect((await provider.transcribeFile(Buffer.from('sound'), 'audio/m4a', 'chunk.m4a', { language: 'ko' })).text).toBe('오늘 할 일을 정리해 줘.');
  expect([sent[0]!.get('model'), sent[0]!.get('languages[]'), sent[0]!.get('language')]).toEqual(['gpt-transcribe', 'ko', null]);
});

test('any other model stays the one that was asked for, with its one language', async () => {
  await new OpenAIWhisperProvider({ id: 'openai-whisper', apiKey: 'played', model: 'whisper-1', baseUrl }).transcribeFile(Buffer.from('sound'), 'audio/m4a', 'chunk.m4a', { language: 'ko' });
  expect([sent[0]!.get('model'), sent[0]!.get('language')]).toEqual(['whisper-1', 'ko']);
});

test('the request of the phone for what the watch heard comes back as words', async () => {
  const form = new FormData(); form.append('file', new Blob(['sound'], { type: 'audio/m4a' }), 'chunk.m4a');
  const before = process.env.OPENAI_BASE_URL; process.env.OPENAI_BASE_URL = baseUrl;
  try {
    const res = await handleAudioStt(new Request('http://hq.invalid/v1/audio/stt?model=gpt-realtime-whisper', { method: 'POST', body: form }), { apiKey: 'played' });
    expect([res.status, (await res.json() as { text: string }).text]).toEqual([200, '오늘 할 일을 정리해 줘.']);
  } finally { if (before === undefined) delete process.env.OPENAI_BASE_URL; else process.env.OPENAI_BASE_URL = before; }
});
