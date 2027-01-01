/**
 * TERMINAL-KEEPS-ITS-TEXT — when a terminal takes the size of its place on the screen.
 *
 * Every size a shell hears of makes it write its line again, and a full-screen program draws itself again. A page that opens
 * grows its place in steps (0, 131, 548, 550 px): each step reached the shell, and what stood there was written over. So the
 * size counts only when the place is seen, has room for a terminal, and has stopped moving.
 */
const QUIET_MS = 120; // not-policy: seven frames without a change; a person does not see the wait
const HIDDEN_WAIT_MS = 1_000; // not-policy: a terminal nobody sees still starts its shell, but with no size of its own
const LOOK_AGAIN_MS = 200; // not-policy: nothing tells a page that a hidden part of it is seen again
const LEAST = { width: 80, height: 32 }; // not-policy: pixels; less than ten letters in two lines is a place that closes or opens

export interface GridPlace { clientWidth?: number; clientHeight?: number; getAnimations?: unknown }

/** Is there room for a terminal? A place that cannot be measured counts as one with room. */
function hasRoom(place: GridPlace): boolean {
  if (typeof place.clientWidth !== 'number' || typeof place.clientHeight !== 'number') return true;
  return place.clientWidth >= LEAST.width && place.clientHeight >= LEAST.height;
}

/** Behind another cell that fills the space (the browser) a terminal is laid out as wide as that, and hidden. */
function isHidden(place: GridPlace): boolean {
  return typeof Element !== 'undefined' && place instanceof Element && getComputedStyle(place).visibility === 'hidden';
}

/** A size change that is drawn in steps (a CSS transition) around this place has not ended. */
function placeMoves(place: GridPlace): boolean {
  if (typeof document === 'undefined' || typeof document.getAnimations !== 'function' || typeof CSSTransition === 'undefined') return false;
  return document.getAnimations().some((a) => a instanceof CSSTransition && a.playState === 'running'
    && /^(grid-template|width|height|flex|inset|left|right|top|bottom|margin|padding)/.test(a.transitionProperty)
    && a.effect instanceof KeyframeEffect && a.effect.target?.contains(place as unknown as Node) === true);
}

export interface SettledGrid {
  /** The place may have another size now. */
  changed(): void;
  /** true = fitted to a place that is seen; false = nobody sees it for now. Resolves once. */
  readonly ready: Promise<boolean>;
  /** The grid is the one of its place: not while the place moves, and not before it was seen. */
  readonly fitted: boolean;
  dispose(): void;
}

export function createSettledGrid(place: GridPlace, fit: () => void, afterFit: () => void = () => {}, known = false): SettledGrid {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tell: (seen: boolean) => void = () => {};
  const ready = new Promise<boolean>((resolve) => { tell = resolve; });
  let fitted = false;
  const take = () => { fit(); fitted = true; tell(true); afterFit(); };
  const settle = () => {
    timer = undefined;
    if (!hasRoom(place) || isHidden(place) || placeMoves(place)) { changed(); return; }
    take();
  };
  function changed(): void {
    if (timer !== undefined) clearTimeout(timer);
    fitted = false;
    timer = !hasRoom(place) ? undefined // a place that gets room says so itself
      : isHidden(place) ? setTimeout(changed, LOOK_AGAIN_MS) // wait-reason: hidden behind another cell; it is looked at again until it is seen
        : setTimeout(settle, QUIET_MS); // wait-reason: the place must have stopped moving
  }
  const hidden = setTimeout(() => tell(false), HIDDEN_WAIT_MS); // wait-reason: a terminal in a closed place must still start its shell
  if (known || typeof place.clientWidth !== 'number') { if (hasRoom(place) && !isHidden(place)) take(); }
  else changed();
  return {
    changed, ready,
    get fitted() { return fitted; },
    dispose() { if (timer !== undefined) clearTimeout(timer); clearTimeout(hidden); tell(false); },
  };
}
