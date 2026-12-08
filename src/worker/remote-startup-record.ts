import type { UniverseStamp } from './remote-universe.js';

/** Parent-side receipt for a single SSH attempt, including unsuccessful ones. */
export interface RemoteStartupRecord extends UniverseStamp {
  readonly taskId: string;
  readonly host: string;
  readonly ok: boolean;
  readonly exit: number | null;
  readonly lines: readonly string[];
}
