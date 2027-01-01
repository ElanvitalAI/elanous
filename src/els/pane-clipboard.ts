// ELS-DRAG-COPY (대표 12-06 10:3x «els 마우스 드래그 시 클립보드 복사가 동작 안 함»).
// A pane program that takes the mouse itself (Claude Code, eln, vim …) does its own drag selection and copies it with an
// OSC 52 clipboard write into ITS terminal — the pane's emulator, which drops it. herdr / tmux (set-clipboard) pass that
// write on to the person's terminal; els now does the same: the server finds OSC 52 writes in the pane's output and sends
// the text to the attached views, which copy it the way an els selection is copied (pbcopy on a local Mac, OSC 52 through
// the person's terminal otherwise). A clipboard READ (`?`) is never answered.

const START = '\u001b]52;';
/** A write longer than this is not a clipboard write (a runaway sequence): dropped, the scan starts over. */
const MAX_SEQUENCE_CHARS = 8 * 1024 * 1024; // not-policy: memory guard against a runaway unterminated escape, not a tuning knob
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Feed pane output chunks; each call returns the texts the chunk completed (a sequence split across chunks is held). */
export function createOsc52Scanner(): { feed: (chunk: string) => string[] } {
  let held = '';
  return {
    feed(chunk) {
      let text = held + chunk;
      held = '';
      const out: string[] = [];
      for (;;) {
        const at = text.indexOf(START);
        if (at < 0) {
          // Keep a tail that could be the start of a sequence cut by the chunk boundary.
          for (let keep = Math.min(START.length - 1, text.length); keep > 0; keep--) {
            if (START.startsWith(text.slice(text.length - keep))) { held = text.slice(text.length - keep); break; }
          }
          return out;
        }
        const body = at + START.length;
        // The write ends at BEL or ST. Any other ESC first (a new sequence — even another OSC 52) means this one was cut
        // off: it is dropped and the scan goes on from that ESC, so the next write is still copied.
        const bel = text.indexOf('\u0007', body);
        const esc = text.indexOf('\u001b', body);
        if (esc >= 0 && (bel < 0 || esc < bel) && text[esc + 1] !== '\\') {
          if (esc + 1 < text.length) { text = text.slice(esc); continue; }
          held = text.slice(at);                                   // a lone ESC at the end: ST or not, the next chunk tells
          return out;
        }
        const end = esc >= 0 && (bel < 0 || esc < bel) ? esc : bel;
        if (end < 0) {
          if (text.length - at <= MAX_SEQUENCE_CHARS) held = text.slice(at);
          return out;
        }
        const payload = text.slice(body, end);
        text = text.slice(end + (end === esc ? 2 : 1));
        const semi = payload.indexOf(';');
        const data = semi < 0 ? '' : payload.slice(semi + 1);
        if (!data || !BASE64.test(data)) continue;              // a read (?), an empty clear or not base64: nothing to copy
        // Canonical base64 only (padded, or unpadded): a lenient decode of a bad padding (`YQ=`) would copy the wrong text.
        let decoded: string;                                      // atob, not Buffer: the terminal of the app reads the same writes in a page
        try {
          const bytes = atob(data);
          if (btoa(bytes).replace(/=+$/, '') !== data.replace(/=+$/, '')) continue;
          decoded = new TextDecoder('utf-8', { ignoreBOM: true }).decode(Uint8Array.from(bytes, (letter) => letter.charCodeAt(0)));
        } catch { continue; }
        if (decoded) out.push(decoded);
      }
    },
  };
}
