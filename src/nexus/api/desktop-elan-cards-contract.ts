// DESKTOP-ELAN-CARDS · January Agents screen.

export interface DesktopElanCard {
  readonly id: string;
  readonly supervises: string | null;
  readonly lastTickAt: string | null;
  readonly lastAction: string | null;
  readonly nextCheck: { readonly kind: 'event' | 'scheduled'; readonly maxWaitMinutes: number | null } | null;
}

export interface DesktopElanCardsResponse {
  readonly cards: readonly DesktopElanCard[];
}
