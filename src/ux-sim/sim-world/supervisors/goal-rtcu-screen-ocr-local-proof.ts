import { strict as assert } from 'node:assert';
import { LLMVisionProvider } from '../../../ocr/llm-vision.js';
import { TesseractProvider } from '../../../ocr/tesseract.js';
import { runVisionScreenQuery } from '../../../voice/vision-screen-query.js';
import type { ScreenOcrReader } from '../../../rtcu/screen-ocr-local.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic recognizer events enter the registered provider's real run() method.
// No subprocess is introduced: setsid/double-fork/sync-busy/reaper/windows/inherited-fd are n/a.
export async function exerciseScreenOcr() {
  const image = Buffer.from('synthetic-screen-frame');
  let visionCalls = 0;
  const table: { case: string; baseline: number; visionCalls: number; avoided: number }[] = [];
  const cases = [
    { name: 'clear', text: 'Save\nCancel', confidence: 96, status: 'accepted', calls: 0 },
    { name: 'uncertain', text: 'Save', confidence: 24, status: 'low-confidence', calls: 1 },
    { name: 'empty', text: ' \n ', confidence: 99, status: 'empty', calls: 1 },
    { name: 'missing-confidence', text: 'Save', confidence: undefined, status: 'low-confidence', calls: 1 },
    { name: 'invalid-confidence', text: 'Save', confidence: 101, status: 'low-confidence', calls: 1 },
  ];
  for (const c of cases) {
    const local = new TesseractProvider({ recognize: async bytes => {
      assert.deepEqual(bytes, image);
      return { text: c.text, confidence: c.confidence };
    } });
    const before = visionCalls;
    const provider = new LLMVisionProvider({ localOcr: input => local.run(input), llm: async () => {
      visionCalls++; return 'Vision text';
    } });
    const result = await provider.run({ file: image, filename: 'screen.png', mimeType: 'image/png', preferredOutput: 'text' });
    assert.equal(result.ok, true);
    if (!result.ok) throw new Error('OCR failed');
    assert.equal(visionCalls - before, c.calls);
    assert.equal(result.text, c.calls ? 'Vision text' : 'Save\nCancel');
    assert.deepEqual(result.raw.ocr, { status: c.status, rows: c.name === 'empty' ? 0 : c.name === 'clear' ? 2 : 1,
      ...(c.confidence !== undefined && c.confidence <= 100 ? { confidence: c.confidence } : {}),
      visionCalls: c.calls, visionCallsAvoided: 1 - c.calls });
    table.push({ case: c.name, baseline: 1, visionCalls: visionCalls - before, avoided: 1 - c.calls });
  }
  const unavailable: ScreenOcrReader = async () => ({ ok: false, provider: 'tesseract', stage: 'unavailable', message: 'missing' });
  for (const [name, read] of [
    ['unavailable', unavailable], ['failed', async () => { throw new Error('broken'); }],
    ['timeout', () => new Promise<never>(() => {})],
  ] as const) {
    let calls = 0;
    const result = await new LLMVisionProvider({ localOcr: read, llm: async () => { calls++; return 'fallback'; } })
      .run({ file: image, filename: 'screen.png', mimeType: 'image/png', preferredOutput: 'text' });
    assert.equal(calls, 1);
    assert.ok(result.ok);
    assert.equal((result.raw.ocr as { status: string }).status, name);
    table.push({ case: name, baseline: 1, visionCalls: calls, avoided: 0 });
  }
  // Layout/custom-prompt work must never be answered with plain OCR text.
  for (const prompt of [undefined, 'Describe the layout']) {
    let calls = 0;
    const result = await new LLMVisionProvider({ prompt, localOcr: async () => { throw new Error('must not read'); },
      llm: async () => { calls++; return 'layout'; } })
      .run({ file: image, filename: 'screen.png', mimeType: 'image/png', preferredOutput: prompt ? 'text' : 'markdown' });
    assert.ok(result.ok);
    assert.equal((result.raw.ocr as { status: string }).status, 'not-text-request');
    assert.equal(calls, 1);
  }
  let spoken = '', calls = 0;
  const local = new TesseractProvider({ recognize: async () => ({ text: 'Save\nCancel', confidence: 96 }) });
  const voice = await runVisionScreenQuery({ transcript: 'read the screen text' }, {
    resolveFocusedSurface: () => ({ args: {}, surfaceLabel: 'fixture' }),
    dispatchScreenshot: async () => ({ bodyBase64: image.toString('base64') }),
    localOcr: input => local.run(input), visionProvider: async () => { calls++; return 'vision'; },
    speak: async text => { spoken = text; },
  });
  assert.equal(voice.outcome, 'spoken');
  assert.equal(spoken, 'Save\nCancel');
  assert.equal(calls, 0);
  return table;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-RTCU-SCREEN-OCR-LOCAL-PROOF',
  title: 'Local screen OCR rows and measured vision-call reduction with fallback',
  async run(ctx) {
    const table = await exerciseScreenOcr();
    ctx.recorder.event('rtcu.screen-ocr.vision-reduction', { table });
    return { ok: true };
  },
}];
