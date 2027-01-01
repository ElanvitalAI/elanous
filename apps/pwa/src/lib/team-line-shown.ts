// One line speaks for the terminals at a time: while the line of a team stands over the message box, the conductor's bar steps back
// (components/cells/ConductorBar.tsx). Both stand in the same window; nothing is stored.
import { useSyncExternalStore } from 'react';

const lines = new Set<object>(), listeners = new Set<() => void>();
const tell = () => { for (const listener of listeners) listener(); };

/** Said by a team's line while it stands; the answer takes it back. */
export function teamLineStands(): () => void {
  const line = {};
  lines.add(line); tell();
  return () => { lines.delete(line); tell(); };
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useTeamLineShown = (): boolean => useSyncExternalStore(subscribe, () => lines.size > 0, () => false);
