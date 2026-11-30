// Which seat (if any) may run a retro in this TUI. Kept apart from the scheduler so the scheduler stays light.
import { resolveInstance } from '../instance/resolve.js';
import { detectSeatTui } from './seat-boot-preamble.js';

/** The seat whose retro this TUI may run, or null. The seat comes from the one identity door (src/seat/seat-identity.ts ·
 *  SEAT-IDENTITY-WITHOUT-SEAT-STATE: no `seat-state/<SEAT>` folder needed — the retro state write creates its own file), and
 *  a test-universe run never touches the production HQ state. Any lookup failure means no retro. */
export function resolveSeatRetroSeat(
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
  deps: { home?: string; instanceKind?: () => 'prod' | 'test' } = {},
): string | null {
  try {
    const kind = (deps.instanceKind ?? (() => resolveInstance({ ...(env.ELANOUS_STATE_DIR ? { stampedStateDir: env.ELANOUS_STATE_DIR } : {}) }).kind))();
    if (kind !== 'prod') return null;
    return detectSeatTui(cwd, { env, ...(deps.home ? { home: deps.home } : {}) })?.seat ?? null;
  } catch { return null; }
}
