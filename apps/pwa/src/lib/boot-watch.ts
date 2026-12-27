// PAGE-NEVER-STAYS-WHITE — the page's own code can fail to arrive: a 0.6 s break in the line while it loads left an empty white page
// for good, because everything that could say so is in that code (12-25, the tablet road's laps). This part travels inside the page itself.
// It speaks when a script did not arrive, or when nothing has started and nothing new has come for a while. It asks the server
// first and opens the page again only when that answers, so the person never lands on the browser's own error page. A page that has
// started once is never opened again from here: what somebody was typing would be gone. The count of three outlives each reload.

export interface BootWatchTimes { sayMs: number; quietMs: number; askGapMs: number; askLimitMs: number; most: number }
// 출처: first entry over a 250 ms road takes 2.8–3.7 s, so words after 6 s show only when something is wrong; a page still receiving files is left alone.
export const BOOT_TIMES: BootWatchTimes = { sayMs: 6_000, quietMs: 20_000, askGapMs: 1_000, askLimitMs: 4_000, most: 3 };

/** Written to stand alone: it is put into the page as text, so it may use nothing from this file but its two arguments. */
export function bootWatch(w: Window & typeof globalThis, times: BootWatchTimes): void {
  const d = w.document, KEY = 'elanous.boot.again', ko = /^ko/i.test(w.navigator.language || '');
  let again = 0, busy = false, box: HTMLElement | null = null, count = -1, quietSince = Date.now();
  try { again = Number(w.sessionStorage.getItem(KEY)) || 0; } catch { again = times.most; }
  try { w.performance.setResourceTimingBufferSize(2_000); } catch { /* the browser's own 250 */ } // 출처: a page asks for ~70 files; past the browser's 250 the list stops growing and «still coming» could not be seen
  const began = Date.now(), started = () => d.documentElement.dataset.elanousStarted === '1';
  const reload = () => { try { w.sessionStorage.setItem(KEY, String(again + 1)); } catch { /* the person's press still works */ } w.location.reload(); };
  const say = (broken: boolean) => {
    if (!d.body) return;
    if (!box) {
      box = d.createElement('div'); box.setAttribute('role', 'status'); box.setAttribute('data-elanous-boot-watch', '');
      box.style.cssText = 'position:fixed;inset:0;z-index:2147483000;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;padding:24px;text-align:center;font:16px/1.5 system-ui,sans-serif;background:#fbfbfd;color:#1d1d1f';
      const line = d.createElement('p'), button = d.createElement('button'); line.style.margin = '0'; button.type = 'button';
      button.textContent = ko ? '다시 열기' : 'Open again'; button.style.cssText = 'min-height:44px;padding:0 24px;border:0;border-radius:10px;font:inherit;background:#1d1d1f;color:#fff'; button.onclick = reload;
      box.append(line, button); d.body.append(box);
    }
    box.firstElementChild!.textContent = broken ? (ko ? '연결이 잠깐 끊겼어요. 이어지면 다시 열게요.' : 'The connection dropped for a moment. This opens again when it is back.') : (ko ? '여는 중이에요. 조금 오래 걸리고 있어요.' : 'Opening. This is taking a little long.');
  };
  const ask = async () => {
    const stop = new AbortController(), late = w.setTimeout(() => stop.abort(), times.askLimitMs);
    try { return (await w.fetch(w.location.pathname + w.location.search, { cache: 'no-store', signal: stop.signal })).ok; } catch { return false; } finally { w.clearTimeout(late); }
  };
  const recover = async () => {
    if (busy || started()) return;
    busy = true; say(true);
    if (again >= times.most) return; // three in a row did not help: the button is the person's
    while (!started()) { if (await ask()) { if (!started()) reload(); return; } await new Promise((r) => w.setTimeout(r, times.askGapMs)); }
  };
  w.addEventListener('error', (event) => {
    const from = event.target as HTMLElement | null;
    if (from && from.tagName === 'SCRIPT' && !started()) void recover();
  }, true);
  const look = w.setInterval(() => {
    if (started()) { w.clearInterval(look); box?.remove(); try { w.sessionStorage.removeItem(KEY); } catch { /* nothing kept */ } return; }
    const now = Date.now(), have = w.performance.getEntriesByType('resource').length;
    if (have !== count) { count = have; quietSince = now; }
    if (busy) { if (!box) say(true); return; } // a file can fail before the page has a body to write on
    if (now - quietSince >= times.quietMs) void recover(); else if (now - began >= times.sayMs) say(false);
  }, 250);
}

export const BOOT_WATCH_SCRIPT = `try{(${bootWatch.toString()})(window,${JSON.stringify(BOOT_TIMES)})}catch(e){}`;

/** The app says its first screen is up. Called once that screen is really on the page, not when only its empty frame is. */
export function markStarted(): void { if (typeof document !== 'undefined' && document.documentElement) document.documentElement.dataset.elanousStarted = '1'; }
