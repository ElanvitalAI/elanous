// Leaf type module (no imports) — model role unions, re-exported by user-config/types.ts.
// llm.ts and other hubs import them from here without loading the whole config type file (CHAIN-CUT-4 · CHAIN-CUT-3).

export type ModelRole = 'implement' | 'review' | 'research' | 'planning' | 'audit' | 'classify' | 'graph-grow' | 'coordinator' | 'guardian';

/** Usage-row role: a ModelRole, or the general (non-research) core-turn role `main` (OP #124624). */
export type UsageRole = ModelRole | 'main';

export type AgentModelRole = 'coordinator' | 'guardian';
