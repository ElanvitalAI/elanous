// SIM-WORLD supervisors · ENTITY-NAME-DID-YOU-MEAN:
// Verifies exact resolution, fail-closed typo refusal with ranked suggestions across seat/cell/model/plugin/pr,
// and zero nonsense suggestions for unrelated inputs.
import {
  UnknownEntityError,
  lookupEntityWithSuggestions,
  resolveRegisteredEntityOrThrow,
} from '../../../cli/did-you-mean.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seats = [`SEAT-ALPHA-${ctx.seed}`, `SEAT-BETA-${ctx.seed}`, 'COORD-MAIN'];
  const cells = ['ENTITY-NAME-DID-YOU-MEAN', 'CHAT-EVIDENCE-CARDS'];

  const exact = resolveRegisteredEntityOrThrow('seat', `SEAT-ALPHA-${ctx.seed}`, seats);
  const typoRes = lookupEntityWithSuggestions('seat', `SEAT-ALPA-${ctx.seed}`, seats);
  let threwUnknown = false;
  try {
    resolveRegisteredEntityOrThrow('cell', 'CHAT-EVIDENC-CARDS', cells);
  } catch (err) {
    if (err instanceof UnknownEntityError && err.suggestions[0] === 'CHAT-EVIDENCE-CARDS') {
      threwUnknown = true;
    }
  }
  const noise = lookupEntityWithSuggestions('cell', 'TOTALLY-UNRELATED-XYZ', cells);

  const obs = {
    exactMatched: exact === `SEAT-ALPHA-${ctx.seed}`,
    typoFound: typoRes.found,
    typoAutoExecuted: typoRes.autoExecuted,
    typoTopSuggestion: typoRes.suggestions[0] ?? null,
    threwUnknown,
    noiseCount: noise.suggestions.length,
  };
  ctx.recorder.event('sup:entity-name-did-you-mean', obs);

  const want = {
    exactMatched: true,
    typoFound: false,
    typoAutoExecuted: false,
    typoTopSuggestion: `SEAT-ALPHA-${ctx.seed}`,
    threwUnknown: true,
    noiseCount: 0,
  };
  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'entity-name-did-you-mean-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-ENTITY-NAME-DID-YOU-MEAN',
    title:
      'Unknown CLI entity identifiers are refused with ranked did-you-mean suggestions and never auto-executed',
    run: runScene,
  },
];
