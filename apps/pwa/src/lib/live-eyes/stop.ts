// LIVE-EYES-STOP-IS-OURS — cut locally on the first microphone sample that looks like speech.
export function personStarted(person: number, answer: number, voice: number, still: number): boolean {
  // Echo cancellation is not perfect: require a stronger microphone signal while the speaker is sounding.
  return person >= (answer > still ? voice * 2 : voice);
}
