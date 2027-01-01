/** Closed, non-sensitive reasons suitable for a Windows result card. */
export const windowsReasons = {
  'signed-out': 'Nobody is signed in to the virtual PC. Open it and sign in.',
  isolation: 'The virtual PC isolation could not be confirmed. Check its sharing settings and try again.',
  stopped: 'The Windows work was stopped. Start it again when ready.',
  artifact: 'The file from Windows could not be verified. Try again.',
  busy: 'Another job is using the virtual PC. Wait and try again; its release time was not measured.',
} as const;
export type WindowsReason = keyof typeof windowsReasons;
export class WindowsFailure extends Error {
  constructor(readonly reason: WindowsReason) { super('Windows failure'); this.name = 'WindowsFailure'; }
}
