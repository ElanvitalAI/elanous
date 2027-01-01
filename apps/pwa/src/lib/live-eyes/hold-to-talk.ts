// The local audio track, not the remote service, enforces the selected talk mode.
export function applyHoldToTalk(stream: MediaStream | null, mode: 'open' | 'hold', keyDown: boolean): void {
  stream?.getAudioTracks().forEach((track) => { track.enabled = mode === 'open' || keyDown; });
}
