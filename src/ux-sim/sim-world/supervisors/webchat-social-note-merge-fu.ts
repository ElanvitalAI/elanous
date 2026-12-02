// SIM-WORLD supervisors · WEBCHAT-SOCIAL-NOTE-MERGE-FU:
// Verifies distinct Grok notes sharing the same URL are all preserved in socialEvidence and deadline batch merges.
import {
  mergeSocialEvidencePreservingNotes,
  socialEvidence,
} from '../../../research/social-evidence.js';
import type {
  SimWorldScenario,
  SimWorldScenarioContext,
  SimWorldScenarioOutcome,
} from '../types.js';

async function runScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const sharedUrl = `https://x.com/desk/status/${1000 + ctx.seed}`;
  const res = await socialEvidence(`market seed-${ctx.seed}`, `q-${ctx.seed}`, {
    search: async ({ allow_domains }) => {
      if (allow_domains[0] === 'reddit.com') return { hits: [] };
      return {
        hits: [
          { url: sharedUrl, title: 'Bull view', snippet: `Upside thesis seed-${ctx.seed}`, engine: 'grok' },
          { url: sharedUrl, title: 'Bear view', snippet: `Downside risk seed-${ctx.seed}`, engine: 'grok' },
          { url: sharedUrl, title: 'Bull view', snippet: `Upside thesis seed-${ctx.seed}`, engine: 'grok' },
        ],
      };
    },
  });

  const merged = mergeSocialEvidencePreservingNotes([
    res.evidence.slice(0, 1),
    res.evidence,
  ]);

  const obs = {
    preservedCount: res.evidence.length,
    mergedCount: merged.length,
    hasBull: merged.some((e) => e.content.includes(`Upside thesis seed-${ctx.seed}`)),
    hasBear: merged.some((e) => e.content.includes(`Downside risk seed-${ctx.seed}`)),
  };
  ctx.recorder.event('sup:webchat-social-note-merge-fu', obs);

  const want = {
    preservedCount: 2,
    mergedCount: 2,
    hasBull: true,
    hasBear: true,
  };

  if (JSON.stringify(obs) !== JSON.stringify(want)) {
    return {
      ok: false,
      reason: 'webchat-social-note-merge-fu-mismatch',
      diff: JSON.stringify({ obs, want }),
    };
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-WEBCHAT-SOCIAL-NOTE-MERGE-FU',
    title:
      'Social evidence preserves every distinct Grok note on the same URL across collection and deadline batch merges',
    run: runScene,
  },
];
