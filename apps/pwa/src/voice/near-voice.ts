// LISTEN-NEAR-FAR — somebody speaks into the phone and other people talk behind them: the nearest voice is the loudest one, and what stays
// well below it is made quiet before it is sent, so a neighbour's words are not written down as this person's.
const FRAME_MS = 20; // not-policy: one piece of the microphone
const BELOW_DB = 15; // not-policy: chosen on seven made-up scenes with a second talker two steps away (12-28)
const RISE_DB = 1, FALL_DB = 0.03; // not-policy: a knock does not become «the voice»; after a long pause anybody may speak
const HOLD = 300 / FRAME_MS, AHEAD = 160 / FRAME_MS; // not-policy: the soft start and end of a word
const QUIET = 1 / 32; // not-policy: not silence, so the speech service still hears a room

export function levelOf(pcm: Uint8Array): number {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let sum = 0;
  for (let at = 0; at + 1 < pcm.byteLength; at += 2) sum += (view.getInt16(at, true) / 32768) ** 2;
  return 10 * Math.log10(Math.max(1e-10, sum / Math.max(1, pcm.byteLength >> 1)));
}

/** Frames of 20 ms in, the same frames out 160 ms later, the ones far below the near voice made quiet. `end` gives out what still waits. */
export function nearVoice(give: (pcm: Uint8Array) => void): { push(pcm: Uint8Array): void; end(): void } {
  let voice = -60, open = 0;
  const waiting: { pcm: Uint8Array; heard: boolean }[] = [];
  const next = (): void => {
    const one = waiting.shift()!;
    if (one.heard || waiting.some((later) => later.heard)) { give(one.pcm); return; }
    const quiet = Uint8Array.from(one.pcm), view = new DataView(quiet.buffer);
    for (let at = 0; at + 1 < quiet.byteLength; at += 2) view.setInt16(at, Math.round(view.getInt16(at, true) * QUIET), true);
    give(quiet);
  };
  return {
    push(pcm) {
      const level = levelOf(pcm);
      voice = level > voice ? Math.min(level, voice + RISE_DB) : voice - FALL_DB;
      open = level > voice - BELOW_DB ? HOLD : Math.max(0, open - 1);
      waiting.push({ pcm, heard: open > 0 });
      if (waiting.length > AHEAD) next();
    },
    end() { while (waiting.length) next(); },
  };
}
