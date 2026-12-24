// Public-build stand-in for src/rtcu/win-human-demo.ts (release/public-export.yaml `replace:`). The recorder masks the screen with
// rules that ship with the desktop app. Without them it must say so, never record an unmasked screen.
export const WIN_DEMO_UNAVAILABLE = 'This build cannot record a demonstration. Use the Elanous desktop app.';

/** What the command reads of an event before the recorder answers. */
export interface WindowsUiaDemoEvent {
  readonly seq: number; readonly kind: 'click' | 'type' | 'abort' | 'uac' | 'secure-desktop';
  readonly target?: { readonly name: string }; readonly frame?: { readonly app: string; readonly title: string };
}
export interface WindowsDemoDeps {
  readonly dir: string; readonly signingKey: string;
  readonly verdict?: (event: WindowsUiaDemoEvent, frameSha256: string) => 'allow' | 'block' | 'needs-human' | Promise<'allow' | 'block' | 'needs-human'>;
  readonly resolveVault?: (handle: string) => Promise<string | undefined>;
}

export async function recordWindowsHumanDemo(_input: unknown, _deps: WindowsDemoDeps): Promise<{ status: 'done' | 'rejected'; reason: string }> {
  // No stack: the person reads the sentence, not our source lines.
  throw Object.defineProperties(new Error(WIN_DEMO_UNAVAILABLE), { stack: { value: '' }, line: { value: undefined }, sourceURL: { value: undefined } });
}
