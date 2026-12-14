// DESKTOP-ELAN-CARDS · January Agents screen.

export interface DesktopElanCard {
  readonly id: string;
  readonly supervises: string | null;
  readonly lastTickAt: string | null;
  readonly lastAction: string | null;
  readonly nextCheck: { readonly kind: 'event' | 'scheduled'; readonly maxWaitMinutes: number | null } | null;
  /** Who the Elan is for (WEAVE-PALETTE-NO-HQ-KITS-1213 · agent.yaml `audience`) — absent there = `hq`: graphs/loop-agents is the
   *  operating organization's own agents. A normal user's Weave surfaces leave `hq` out (src/graph-kinds/audience.ts). */
  readonly audience: 'product' | 'hq';
}

export interface DesktopElanCardsResponse {
  readonly cards: readonly DesktopElanCard[];
}
