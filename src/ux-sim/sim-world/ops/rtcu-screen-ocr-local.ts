// RTCU-SCREEN-OCR-LOCAL — Local screen OCR rows and measured vision-call reduction with fallback
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LLMVisionProvider } from '../../../ocr/llm-vision.js';
import { TesseractProvider } from '../../../ocr/tesseract.js';
import { runVisionScreenQuery } from '../../../voice/vision-screen-query.js';
import type { ScreenOcrReader, ScreenOcrRow } from '../../../rtcu/screen-ocr-local.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

interface ReductionRow {
  case: string;
  baseline: number;
  visionCalls: number;
  avoided: number;
  ocr: ScreenOcrRow;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RTCU-SCREEN-OCR-LOCAL',
    title: 'Local screen OCR rows and measured vision-call reduction with fallback',
    async run(ctx) {
      const framePath = join(ctx.universeRoot, 'screen-frame.png');
      const image = Buffer.from('synthetic-screen-frame');
      await writeFile(framePath, image);
      const frameBytes = await readFile(framePath);

      let visionCalls = 0;
      const table: ReductionRow[] = [];
      const cases = [
        { name: 'clear', text: 'Save\nCancel', confidence: 96, status: 'accepted', expectedRows: 2, calls: 0 },
        { name: 'uncertain', text: 'Save', confidence: 24, status: 'low-confidence', expectedRows: 1, calls: 1 },
        { name: 'empty', text: ' \n ', confidence: 99, status: 'empty', expectedRows: 0, calls: 1 },
        { name: 'missing-confidence', text: 'Save', confidence: undefined, status: 'low-confidence', expectedRows: 1, calls: 1 },
        { name: 'invalid-confidence', text: 'Save', confidence: 101, status: 'low-confidence', expectedRows: 1, calls: 1 },
      ] as const;

      for (const c of cases) {
        const local = new TesseractProvider({
          recognize: async bytes => {
            if (!Buffer.isBuffer(bytes) || !bytes.equals(frameBytes)) throw new Error('unexpected frame bytes');
            return { text: c.text, confidence: c.confidence };
          },
        });
        const before = visionCalls;
        const provider = new LLMVisionProvider({
          localOcr: input => local.run(input),
          llm: async () => { visionCalls++; return 'Vision text'; },
        });
        const result = await provider.run({ file: frameBytes, filename: 'screen.png', mimeType: 'image/png', preferredOutput: 'text' });
        if (!result.ok) return simWorldFailure(`ocr-run-failed:${c.name}`);
        const delta = visionCalls - before;
        if (delta !== c.calls) return simWorldFailure(`vision-calls:${c.name}:got=${delta}:want=${c.calls}`);
        const expectedText = c.calls ? 'Vision text' : 'Save\nCancel';
        if (result.text !== expectedText) return simWorldFailure(`text:${c.name}:got=${result.text}:want=${expectedText}`);
        const ocr = result.raw.ocr as ScreenOcrRow;
        if (ocr.status !== c.status || ocr.rows !== c.expectedRows || ocr.visionCalls !== c.calls || ocr.visionCallsAvoided !== 1 - c.calls) {
          return simWorldFailure(`ocr-row:${c.name}:${JSON.stringify(ocr)}`);
        }
        table.push({ case: c.name, baseline: 1, visionCalls: delta, avoided: 1 - c.calls, ocr });
      }

      const unavailable: ScreenOcrReader = async () => ({ ok: false, provider: 'tesseract', stage: 'unavailable', message: 'missing' });
      for (const [name, read] of [
        ['unavailable', unavailable],
        ['failed', async () => { throw new Error('broken'); }],
        ['timeout', () => new Promise<never>(() => {})],
      ] as const) {
        let calls = 0;
        const result = await new LLMVisionProvider({ localOcr: read, llm: async () => { calls++; return 'fallback'; } })
          .run({ file: frameBytes, filename: 'screen.png', mimeType: 'image/png', preferredOutput: 'text' });
        if (!result.ok) return simWorldFailure(`fallback-failed:${name}`);
        if (calls !== 1) return simWorldFailure(`fallback-calls:${name}:got=${calls}:want=1`);
        const ocr = result.raw.ocr as ScreenOcrRow;
        if (ocr.status !== name || ocr.visionCalls !== 1 || ocr.visionCallsAvoided !== 0) {
          return simWorldFailure(`fallback-row:${name}:${JSON.stringify(ocr)}`);
        }
        table.push({ case: name, baseline: 1, visionCalls: calls, avoided: 0, ocr });
      }

      // Layout and custom-prompt requests must retain visual reasoning without running local OCR.
      for (const prompt of [undefined, 'Describe the layout'] as const) {
        let calls = 0;
        const result = await new LLMVisionProvider({
          prompt,
          localOcr: async () => { throw new Error('must not read'); },
          llm: async () => { calls++; return 'layout'; },
        }).run({ file: frameBytes, filename: 'screen.png', mimeType: 'image/png', preferredOutput: prompt ? 'text' : 'markdown' });
        if (!result.ok) return simWorldFailure('layout-run-failed');
        const ocr = result.raw.ocr as ScreenOcrRow;
        if (ocr.status !== 'not-text-request' || calls !== 1) {
          return simWorldFailure(`layout-row:${JSON.stringify(ocr)}:calls=${calls}`);
        }
      }

      // Voice literal screen-text request must also skip vision when local OCR is confident.
      let spoken = '';
      let voiceVisionCalls = 0;
      const voiceLocal = new TesseractProvider({ recognize: async () => ({ text: 'Save\nCancel', confidence: 96 }) });
      const voice = await runVisionScreenQuery(
        { transcript: 'read the screen text' },
        {
          resolveFocusedSurface: () => ({ args: {}, surfaceLabel: 'fixture' }),
          dispatchScreenshot: async () => ({ bodyBase64: frameBytes.toString('base64') }),
          localOcr: input => voiceLocal.run(input),
          visionProvider: async () => { voiceVisionCalls++; return 'vision'; },
          speak: async text => { spoken = text; },
        },
      );
      if (voice.outcome !== 'spoken' || spoken !== 'Save\nCancel' || voiceVisionCalls !== 0 || voice.ocr?.visionCallsAvoided !== 1) {
        return simWorldFailure(`voice-ocr-mismatch:${JSON.stringify(voice)}`);
      }

      const totals = {
        baseline: table.reduce((n, r) => n + r.baseline, 0),
        visionCalls: table.reduce((n, r) => n + r.visionCalls, 0),
        avoided: table.reduce((n, r) => n + r.avoided, 0),
      };
      if (totals.baseline !== 8 || totals.visionCalls !== 7 || totals.avoided !== 1) {
        return simWorldFailure(`table-totals-mismatch:${JSON.stringify(totals)}`);
      }

      const reportPath = join(ctx.universeRoot, 'ocr-reduction-table.json');
      await writeFile(reportPath, JSON.stringify({ table, totals }, null, 2));
      ctx.recorder.event('rtcu.screen-ocr.vision-reduction', { table, totals });
      ctx.recorder.event('simkit.metric', { tasks: totals.baseline, completed: totals.baseline, calls: totals.visionCalls });
      return { ok: true };
    },
  },
];
