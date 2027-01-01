// TERMINAL-TAKES-THE-KEYS — a browser ignores focus() on a part of the page that is hidden, and a terminal is hidden for a moment while its
// page comes to the front. So the keys are taken when the terminal is seen; whether it may take them is asked then, not before.
const LOOKS = 90; // not-policy: about a second and a half of frames; a terminal still hidden then stands behind another cell

/** Calls `take` once `place` is seen (at once when it is). The answer stops the waiting. */
export function takeKeysWhenSeen(place: Element | null, take: () => void): () => void {
  let frame: number | undefined;
  const look = (left: number): void => {
    frame = undefined;
    if (!place || typeof getComputedStyle !== 'function' || getComputedStyle(place).visibility !== 'hidden') { take(); return; }
    if (left > 0) frame = requestAnimationFrame(() => look(left - 1));
  };
  look(LOOKS);
  return () => { if (frame !== undefined) cancelAnimationFrame(frame); };
}
