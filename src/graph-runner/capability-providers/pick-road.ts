/** Evidence about this card, not instructions supplied by the graph. */
export interface RoadCard {
  readonly signedApiForStep: boolean | 'unknown';
}

export interface AvailableRoads {
  /** True only after the signed call's read-only check answered successfully. */
  readonly apiCheck: 'answered' | 'failed' | 'unknown';
  /** True only after the browser confirms the target is open or permitted to open. */
  readonly browser: 'open' | 'may-open' | 'unavailable' | 'unknown';
  /** True only after the screen controller confirms that it can handle the target. */
  readonly screen: 'available' | 'unavailable' | 'unknown';
}

export type Road = 'api' | 'browser' | 'screen';
export interface RoadDecision {
  readonly road: Road | null;
  readonly reason: string;
  readonly passedOver: readonly { road: Road; reason: string }[];
}

/** Prefer only roads supported by affirmative, current evidence. This grants no consent. */
export function pickRoad(card: RoadCard, available: AvailableRoads): RoadDecision {
  const passedOver: { road: Road; reason: string }[] = [];
  if (card.signedApiForStep === true && available.apiCheck === 'answered')
    return { road: 'api', reason: 'The signed API answered its read-only check.', passedOver };
  passedOver.push({ road: 'api', reason: card.signedApiForStep === 'unknown'
    ? 'A signed API for this step has not been confirmed.' : card.signedApiForStep === false
      ? 'No signed API for this step.' : 'The API read-only check did not answer successfully.' });
  if (available.browser === 'open' || available.browser === 'may-open')
    return { road: 'browser', reason: available.browser === 'open'
      ? 'The page is open, and no API was confirmed for this step.'
      : 'The browser may open the page, and no API was confirmed for this step.', passedOver };
  passedOver.push({ road: 'browser', reason: 'The browser has not confirmed it can open the target page.' });
  if (available.screen === 'available')
    return { road: 'screen', reason: 'The screen is available, and no API or browser road was confirmed.', passedOver };
  passedOver.push({ road: 'screen', reason: 'The screen controller has not confirmed it can handle the target.' });
  return { road: null, reason: 'No road is confirmed available.', passedOver };
}
