// PHONE-PAGE-ON-A-WEAK-LINE — the typeface was one file of 2 MB, more than all scripts of the chat together, and took the
// line of a phone that did not have it yet just when the chat asked for its list. So in the phone app the letters of the phone come first; Pretendard is fetched when the chat stands
// and the line is quiet, by the letters the page shows (fonts/pretendard-pieces.css: about 250 KB), and shows from the next opening on. The letters of a page that is being read never change.

/** The version in pretendard.css. A new typeface gets a new word here, and is fetched as quietly as the first one. */
export const PHONE_FONT = '1.3.9-pieces';
export const PHONE_FONT_KEY = 'elanous.phone.font';
const QUIET_MS = 5_000, LOOK_MS = 500; // not-policy: how long nothing new comes before a page counts as done

/** In the page's head, before the first letter is drawn: this phone has the typeface. */
export const PHONE_FONT_BOOT_SCRIPT = `try{if(localStorage.getItem('${PHONE_FONT_KEY}')==='${PHONE_FONT}')document.documentElement.dataset.phoneFont=''}catch(e){}`;

/** The first screen is up and nothing new has come for a while. It waits as long as it takes: a weak line is what this is for. */
export function whenQuiet(signal: AbortSignal, quietMs = QUIET_MS, lookMs = LOOK_MS): Promise<void> {
  return new Promise((done) => {
    let count = -1, since = Date.now();
    const look = setInterval(() => { // wait-reason: a browser does not say when a page has asked for the last thing
      const now = Date.now(), have = performance.getEntriesByType('resource').length;
      if (have !== count) { count = have; since = now; }
      if (!signal.aborted && (document.documentElement.dataset.elanousStarted !== '1' || now - since < quietMs)) return;
      clearInterval(look); done();
    }, lookMs);
  });
}

/** Into the browser's store, without showing it: no letter of this page is drawn with it. */
export async function fetchPhoneFont(signal: AbortSignal, quiet: typeof whenQuiet = whenQuiet): Promise<void> {
  try {
    if (localStorage.getItem(PHONE_FONT_KEY) === PHONE_FONT) return;
    await quiet(signal);
    if (signal.aborted) return;
    const faces = await document.fonts.load('16px "Pretendard Variable"', `가 A0 ${document.body.innerText ?? ''}`);
    if (faces.length) localStorage.setItem(PHONE_FONT_KEY, PHONE_FONT);
  } catch { /* the letters of the phone stay; the next opening tries again */ }
}
