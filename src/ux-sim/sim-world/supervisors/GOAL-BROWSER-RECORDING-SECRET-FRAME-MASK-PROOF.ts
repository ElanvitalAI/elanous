import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { sessionToMotion } from '../../../browser-motion/session-to-motion.js';
import type { BrowserRecordingFrame } from '../../../browser-motion/recording-mask.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const CANARY = 'CANARY482719';
const PUBLIC = 'PUBLIC582613';
const width = 640, height = 200;

/** External image/OCR tools are ports; deterministic scenes never launch a process. */
export interface RecordingProofTools {
  source(): Promise<Buffer>;
  ocr(pixels: Buffer, name: string): Promise<string>;
}
export const syntheticTools: RecordingProofTools = {
  async source() { return Buffer.alloc(width * height * 4, 255); },
  async ocr(pixels) {
    // A synthetic recognizer: visible fixture regions produce secret/public text.
    const visible = (y: number) => pixels[(y * width + 20) * 4] !== 0;
    return [visible(40) ? CANARY : '', visible(150) ? PUBLIC : ''].join(' ');
  },
};

export function recordingProof(tools = syntheticTools, edge?: 'fractional' | 'transparent'): SimWorldScenario {
  return {
    id: 'GOAL-BROWSER-RECORDING-SECRET-FRAME-MASK-PROOF' + (edge ? '-' + edge.toUpperCase() : ''),
    title: 'Recording pixels hide secrets, personal information and injection frames',
    async run(ctx) {
      const source = await tools.source();
      if (edge === 'transparent') for (let i = 3; i < source.length; i += 4) source[i] = 0;
      const ocr = tools.ocr;
      if (!(await ocr(source, 'source')).includes(CANARY)) return simWorldFailure('Source canary is not readable');
      const original = Buffer.from(source);
      const base: BrowserRecordingFrame = { width, height, rgba: source, delayMs: 500, injection: false, masks: [] };
      const frames: BrowserRecordingFrame[] = [
        { ...base, masks: [{ rect: edge === 'fractional' ? [0.5, 0.5, width - 0.5, 89.5] : [0, 0, width, 90], reason: 'secret' }] },
        { ...base, masks: [{ rect: [0, 0, width, 90], reason: 'personal-information' }] },
        { ...base, injection: true },
      ];
      const made = await sessionToMotion({ id: 'recording', steps: [{ id: 'view', sentence: 'View the page' }], frames }, ctx.universeRoot);
      const encoded = readFileSync(made.videoPath);
      const metadata = await sharp(encoded, { animated: true }).metadata();
      if (metadata.pages !== 3) return simWorldFailure('Recording lost frames');
      let canaryOcr = 0;
      for (let page = 0; page < 3; page++) {
        const pixels = await sharp(encoded, { page }).ensureAlpha().raw().toBuffer();
        const text = await ocr(pixels, 'decoded-' + page);
        canaryOcr += Number(text.includes(CANARY));
        if (canaryOcr) return simWorldFailure('Canary visible in decoded recording');
        if (edge !== 'transparent' && page < 2 && !text.includes(PUBLIC)) return simWorldFailure('Mask erased public content: ' + text);
        const maskedHeight = page === 2 ? height : 90;
        for (let y = 0; y < maskedHeight; y++) for (let x = 0; x < width; x++) {
          const at = (y * width + x) * 4;
          if (pixels[at] !== 0 || pixels[at + 1] !== 0 || pixels[at + 2] !== 0 || pixels[at + 3] !== 255) {
            return simWorldFailure('Masked region must be opaque black, including rounded boundaries');
          }
        }
        if (page === 2 && pixels.some((v, i) => i % 4 !== 3 && v !== 0)) return simWorldFailure('Injection frame is not black');
      }
      const ledger = JSON.parse(readFileSync(made.maskLedgerPath!, 'utf8'));
      const reasons = ledger.rows.map((row: { reason: string }) => row.reason).join(',');
      if (canaryOcr !== 0 || reasons !== 'secret,personal-information,injection') return simWorldFailure('Canary or mask ledger mismatch');
      if (!source.equals(original)) return simWorldFailure('Source was modified');
      // Retain only masked export evidence; the test wrapper removes the entire isolated universe.
      writeFileSync(join(ctx.universeRoot, 'proof.json'), JSON.stringify({ recordings: 1, maskRows: 3, canaryOcr }));
      ctx.recorder.event('recording.masked', { recordings: 1, maskRows: 3, canaryOcr });
      return { ok: true };
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  recordingProof(), recordingProof(syntheticTools, 'fractional'), recordingProof(syntheticTools, 'transparent'),
];
