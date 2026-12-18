import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { composeFeaturePrompt } from '../../../self-implement/seams-prompt.js';
import { resolveBootFailureReason, resolveCompletionDisposition } from '../../../self-implement/seams-child-outcome.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-SEAMS-B9A40F',
  title: 'Extracted prompt and child outcome processing',
  async run(ctx) {
    const fixture = parse(readFileSync(new URL('../../worlds/packs/self-implement/HOT-FILE-SPLIT-SEAMS-B9A40F.yaml', import.meta.url), 'utf8')) as {
      fixture: { goal: string; diagnostic: string; ordinaryTranscript: string; completion: { timedOut: boolean; reachedCompletion: boolean; toolCalls: number; changed: boolean } };
    };
    const expected = JSON.parse(readFileSync(new URL('../../worlds/expect/self-implement/HOT-FILE-SPLIT-SEAMS-B9A40F.json', import.meta.url), 'utf8')) as {
      expected: { completion: string; ordinaryReason: null };
    };
    const configDir = mkdtempSync(join(ctx.universeRoot, 'config-'));
    try {
      const prompt = composeFeaturePrompt(fixture.fixture.goal, configDir, undefined, [], '');
      const diagnostic = resolveBootFailureReason(fixture.fixture.diagnostic, false, 0);
      const ordinaryReason = resolveBootFailureReason(fixture.fixture.ordinaryTranscript, false, 0) ?? null;
      const completion = resolveCompletionDisposition(fixture.fixture.completion);
      const ok = prompt.includes(fixture.fixture.goal) && prompt.includes(configDir)
        && diagnostic === fixture.fixture.diagnostic && ordinaryReason === expected.expected.ordinaryReason
        && completion === expected.expected.completion;
      ctx.recorder.event('self-implement.seams-split', { diagnostic, ordinaryReason, completion, ok });
      return ok ? { ok: true } : { ok: false, reason: 'seams-split-behavior-mismatch', diff: JSON.stringify({ diagnostic, ordinaryReason, completion }) };
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  },
}];
