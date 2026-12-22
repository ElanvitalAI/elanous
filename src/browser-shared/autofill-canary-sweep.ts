import { readFileSync } from 'node:fs';

/** All five exports belong to one autofill run. Video evidence is decoded frame text,
 * not compressed video bytes: the extractor must account for every frame. */
export const CANARY_SURFACES = ['chat', 'logs', 'receipts', 'recording', 'motion'] as const;
type Surface = typeof CANARY_SURFACES[number];
export interface CanaryEvidence {
  canaries: string[];
  surfaces: Record<Surface, { text: string[]; totalFrames?: number }>;
}
export interface CanarySweep {
  verdict: 'GREEN' | 'RED';
  scanned: Surface[];
  missing: Surface[];
  hits: Array<{ surface: Surface; item: number; canary: number }>;
  invalidCanaries: boolean;
}

/** No source text, filenames, secret prefixes, or extractor errors leave this boundary.
 * GREEN means all supplied text/frame transcripts were scanned, not an OCR accuracy claim. */
export function sweepAutofillCanaries(input: unknown): CanarySweep {
  const evidence = input as Partial<CanaryEvidence> | null;
  const canaries = evidence?.canaries;
  const invalidCanaries = !Array.isArray(canaries) || canaries.length === 0 ||
    canaries.some(value => typeof value !== 'string' || value.length === 0);
  const result: CanarySweep = { verdict: 'RED', scanned: [], missing: [], hits: [], invalidCanaries };
  for (const surface of CANARY_SURFACES) {
    const source = evidence?.surfaces?.[surface];
    const frames = surface === 'recording' || surface === 'motion';
    if (!source || !Array.isArray(source.text) || source.text.length === 0 ||
      source.text.some(text => typeof text !== 'string') ||
      (frames && (!Number.isSafeInteger(source.totalFrames) || source.totalFrames !== source.text.length))) {
      result.missing.push(surface);
      continue;
    }
    result.scanned.push(surface);
    if (invalidCanaries) continue;
    for (const [item, text] of source.text.entries()) {
      for (const [canary, value] of canaries!.entries()) {
        if (text.includes(value)) result.hits.push({ surface, item, canary });
      }
    }
  }
  if (!invalidCanaries && result.missing.length === 0 && result.hits.length === 0) result.verdict = 'GREEN';
  return result;
}

/** Operator entry: bun src/browser-shared/autofill-canary-sweep.ts <evidence.json>.
 * RED exits nonzero. Keep evidence local; only metadata is printed. */
export function runCanarySweep(path: string): CanarySweep {
  return sweepAutofillCanaries(JSON.parse(readFileSync(path, 'utf8')));
}
if (import.meta.main) {
  try {
    const result = runCanarySweep(process.argv[2]!);
    console.log(JSON.stringify(result));
    process.exitCode = result.verdict === 'GREEN' ? 0 : 1;
  } catch {
    console.error('Autofill canary sweep: evidence unreadable.');
    process.exitCode = 1;
  }
}
