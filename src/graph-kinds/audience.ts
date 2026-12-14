// WEAVE-PALETTE-NO-HQ-KITS-1213 (P1 · mbpo 0.4.14-dev.0 실기) — a new person's Weave editor listed the operating organization's
// own machinery: 12 `kit:*` node kinds and 7 fleet organ cards (dsp · guardian · fed-auditor …).
// ONE rule for every Weave surface (the node palette both groups, the run-graph canvas palette, the editor's Elan cards and
// the Workbench canvas cell): an entry declared `audience: hq` is shown only with Settings → Advanced («Show advanced and admin
// tools» · the desktop menu tree's `advanced` word). The declaration lives with the thing — node kinds in the registry /
// plugin node YAML (`audience:`), Elan cards in graphs/loop-agents/<id>/agent.yaml (absent = hq: that folder is the fleet's
// own agents). Nothing is deleted: graphs that already use a kit still validate and run.
// Pure — the daemon, the PWA and the sim scene import it (no fs · no window).

import type { NodeKindAudience } from './registry.js';

export interface AudienceView {
  /** Settings → Advanced (developer mode) is on. */
  readonly advanced: boolean;
}

/** Shown to this viewer? A missing audience is `product` (everyone). */
export function audienceVisible(audience: NodeKindAudience | string | null | undefined, view: AudienceView): boolean {
  return audience !== 'hq' || view.advanced;
}

/** The entries this viewer sees, in their order. */
export function visibleForAudience<T extends { readonly audience?: NodeKindAudience | string | null }>(entries: readonly T[], view: AudienceView): T[] {
  return entries.filter((entry) => audienceVisible(entry.audience, view));
}
