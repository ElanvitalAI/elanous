// kit/brain-door/capsule-ready — can this host start a capsule on this route now? (CAPSULE-LIVE-BRAIN-PARITY #49850 ⊕ CAPSULE-BRAIN-BY-DOOR)
// The worker itself answers with the credentials it would run on; only fixed words leave the host. Placement asks the door, never the host.
import { brainLoginProbe } from '../../secret/codex-cli-mirror.js';

/** One worker's answer for a pinned brain: true / false · null = it did not answer (unreachable, or an install without this check). */
export function capsuleRouteProbe(env: Readonly<Record<string, string>>, login: boolean, path: string, run: (script: string) => string | null): boolean | null {
  const exports = Object.entries(env).map(([key, value]) => {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) throw new Error('Invalid brain environment name');
    return `export ${key}='${value.replaceAll("'", "'\\''")}'`;
  });
  let lines: string[];
  try { lines = run([path, ...exports, ...(login ? [brainLoginProbe] : []), 'eln brain probe --capsule --json --no-ping'].join('\n'))?.split(/\r?\n/) ?? []; } catch { return null; }
  const answers = lines.flatMap(line => { try { const r = (JSON.parse(line) as { ready?: unknown }).ready; return typeof r === 'boolean' ? [r] : []; } catch { return []; } });
  return answers.length ? answers.includes(true) && (!login || lines.includes('brain_login=ok')) : null;
}

/** null = ready · a reason = not · undefined = the worker did not answer (the caller's older check decides). */
export function capsuleReady(ask: { host: string; route: string; account?: { env: string; name: string }; path: string }, run: (script: string) => string | null): string | null | undefined {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { resolveBrain, seedBrainEnv } = require('../brain-supply/live.js') as typeof import('../brain-supply/live.js');
  const entry = resolveBrain(ask.route);
  if (!entry) return `${ask.route}: no capsule brain env for this route`;
  const ok = capsuleRouteProbe({ ...seedBrainEnv(entry), ...(ask.account ? { [ask.account.env]: ask.account.name } : {}) }, !!ask.account, ask.path, run);
  return ok === null ? undefined : ok ? null : `the worker on ${ask.host} has no live login for ${ask.route}`;
}

/** The worker's side: is this vendor CLI signed in here? What detection cannot tell (agy says only «installed») is asked of the CLI itself
 *  — read as «no», it kept agy out of every capsule (12-22). Not installed or no answer = no. */
export function vendorSignedIn(cli: 'claude' | 'agy', detected: boolean | null | undefined, run: (script: string) => string | null): boolean {
  if (typeof detected === 'boolean') return detected;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { bodySigninTest } = require('../fleet-conductor/mission-brain.js') as typeof import('../fleet-conductor/mission-brain.js');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { loadBodyLoginPolicy } = require('../body-login/index.js') as typeof import('../body-login/index.js');
  const { setup, test } = bodySigninTest(loadBodyLoginPolicy().bodies[cli]);
  return run([...setup, `if ${test}; then echo signed-in; fi`].join('\n'))?.trim().endsWith('signed-in') === true;
}
