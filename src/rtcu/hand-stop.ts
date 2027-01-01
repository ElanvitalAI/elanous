// Public-build stand-in for src/rtcu/hand-stop.ts (release/public-export.yaml `replace:`). The stop switch ships with the desktop
// app. Asking this build to stop a run must say where to stop it, never answer as if something had stopped.
export const HAND_STOP_UNAVAILABLE = 'This build cannot stop screen control. Stop it with Stop in the Elanous tray menu.';

// No stack: a person who types `rtcu stop` reads the sentence, not our source lines.
const refusal = (): Error => Object.defineProperties(new Error(HAND_STOP_UNAVAILABLE), { stack: { value: '' }, line: { value: undefined }, sourceURL: { value: undefined } });

export function requestHandStop(_stateRoot: string, _via: 'tray' | 'cli'): void { throw refusal(); }

export function holdHandStop(_stateRoot: string, _via: string): void { throw refusal(); }

export function watchHandStop(_stateRoot: string, _app: string, _onStop: () => void, _pollMs = 50): () => void {
  throw refusal();
}

export function activeHandRun(_stateRoot: string, _strict = false): { app: string } | null { return null; }
