// WEAVE-PALETTE-NO-HQ-KITS-1213 — which Elan cards a viewer sees on the editor's top row and the Workbench canvas cell.
// Pure (no React · no `@/`): CanvasAgentCatalog draws with it and the sim scene graph/WEAVE-PALETTE-NO-HQ-KITS-1213 runs it.
import { visibleForAudience } from '../../../../../src/graph-kinds/audience';

export interface AudienceCard { readonly canvas?: string; readonly audience?: 'product' | 'hq' | string }

/**
 * The operating organization's own Elans (`audience: hq` · dsp · guardian · fed-auditor …) only with Settings → Advanced.
 * A chat widget naming one Elan (`agentId`) still draws it — the person asked for that one.
 */
export function visibleCanvasCards<T extends AudienceCard>(cards: readonly T[], view: { advanced: boolean; agentId?: string }): T[] {
  const drawable = cards.filter((card) => typeof card.canvas === 'string');
  return view.agentId ? drawable : visibleForAudience(drawable, view);
}
