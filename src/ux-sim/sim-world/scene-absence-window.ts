// SCENE-HAS-NO-REVIEW-WINDOW: scenes read no wall-clock review window (src/kit/sim-scene-mark); one that measures
// behaviour inside an absence delegation states this window instead.
/** The absence-delegation window a scene states for itself when it measures behaviour inside one.
 *  The days of the scenes written against the shipped 12-15 window lie inside it. */
export const SCENE_ABSENCE_WINDOW = { id: 'scene-window', grantedAt: '2026-12-15T02:50:00Z', expiresAt: '2026-12-31T00:00:00Z' } as const; // not-policy: a scene's own window
