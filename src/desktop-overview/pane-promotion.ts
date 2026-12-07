export const DESKTOP_PANE_PROMOTION_PATH = '/v1/desktop/overview/promote';

export interface DesktopPanePromotion {
  readonly terminalIds: readonly string[];
}

export interface DesktopPromotedOrgan {
  readonly id: string;
  readonly title: string;
  readonly captain: string;
  readonly terminalIds: readonly string[];
}
