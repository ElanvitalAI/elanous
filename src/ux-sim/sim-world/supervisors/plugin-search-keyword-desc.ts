// SIM-WORLD supervisors · PLUGIN-SEARCH-KEYWORD-DESC:
// Verifies combined installed+market plugin search over keywords, description, and capabilities with scored evidence.
import {
  loadPluginSearchPolicy,
  mergeInstalledAndMarketPlugins,
  searchPlugins,
} from '../../../plugins/install/plugin-search.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const policy = loadPluginSearchPolicy();
  const docs = mergeInstalledAndMarketPlugins(
    [
      {
        id: `calendar-kit-${ctx.seed}`,
        source: 'installed',
        description: 'Team calendar schedule synchronization',
        keywords: ['calendar', '일정'],
        capabilities: [
          {
            name: 'calendar.list_events',
            whenToUse: 'Check upcoming 일정 or meetings',
          },
        ],
      },
    ],
    [
      {
        id: `doc-translate-${ctx.seed}`,
        source: 'market',
        market: 'official',
        description: 'Translate technical manuals accurately',
        keywords: ['translate', '번역'],
        capabilities: [
          {
            name: 'doc.translate_manual',
            whenToUse: 'Use when translating PDF manuals',
          },
        ],
      },
    ],
  );

  const byCap = searchPlugins(docs, 'doc.translate_manual', { policy });
  const byNatural = searchPlugins(docs, '일정 schedule', { policy });
  const noMatch = searchPlugins(docs, 'nonexistent-capability-xyz', { policy });

  const obs = {
    capTopMatches: byCap.results[0]?.id === `doc-translate-${ctx.seed}`,
    capHasEvidence: byCap.results[0]?.matchedFields.includes('capability') === true,
    naturalTopMatches: byNatural.results[0]?.id === `calendar-kit-${ctx.seed}`,
    naturalHasKeywordAndDesc:
      byNatural.results[0]?.matchedFields.includes('keyword') === true &&
      byNatural.results[0]?.matchedFields.includes('description') === true,
    emptyCount: noMatch.results.length,
  };
  ctx.recorder.event('sup:plugin-search-keyword-desc', obs);

  const want = {
    capTopMatches: true,
    capHasEvidence: true,
    naturalTopMatches: true,
    naturalHasKeywordAndDesc: true,
    emptyCount: 0,
  };

  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'plugin-search-keyword-desc-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-PLUGIN-SEARCH-KEYWORD-DESC',
    title:
      'Plugin search indexes installed and market manifests across keywords, description, and capabilities with scored field evidence',
    run: runScene,
  },
];
